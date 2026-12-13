//! Session resolution (port of `app/core/deps.py`): access-token cookie
//! first, `Authorization: Bearer` fallback; household membership lookup.

use axum::extract::FromRequestParts;
use axum::http::{HeaderMap, StatusCode, request::Parts};
use sqlx::Row;

use crate::SharedState;
use crate::crypto;
use crate::error::{ApiError, ApiResult};

pub const ACCESS_COOKIE: &str = "access_token";
pub const REFRESH_COOKIE: &str = "refresh_token";

#[derive(Clone, Debug)]
pub struct User {
    /// 32-hex storage id.
    pub id: String,
    pub username: String,
    pub role: String,
    pub is_active: bool,
}

impl User {
    pub fn response(&self) -> serde_json::Value {
        serde_json::json!({
            "id": crate::db::api_id(&self.id),
            "username": self.username,
            "role": self.role,
        })
    }
}

pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(axum::http::header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v.trim_matches('"').to_string())
        .filter(|v| !v.is_empty())
}

pub async fn load_user(state: &SharedState, id: &str) -> ApiResult<Option<User>> {
    let row = sqlx::query("SELECT id, username, role, is_active FROM users WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?;
    Ok(row.map(|r| User {
        id: r.get("id"),
        username: r.get("username"),
        role: r.get("role"),
        is_active: r.get::<i64, _>("is_active") != 0,
    }))
}

impl FromRequestParts<SharedState> for User {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &SharedState) -> Result<Self, ApiError> {
        let token = cookie(&parts.headers, ACCESS_COOKIE).or_else(|| {
            let h = parts
                .headers
                .get(axum::http::header::AUTHORIZATION)?
                .to_str()
                .ok()?;
            (h.len() > 7 && h[..7].eq_ignore_ascii_case("bearer "))
                .then(|| h[7..].trim().to_string())
        });
        let Some(token) = token else {
            return Err(ApiError::unauthorized("Not authenticated"));
        };
        let claims = crypto::decode_access_token(&state.cfg.secret_key, &token)
            .filter(|c| c.get("type").and_then(|t| t.as_str()) == Some("access"))
            .ok_or_else(|| ApiError::unauthorized("Invalid token"))?;
        let sub = claims
            .get("sub")
            .and_then(|s| s.as_str())
            .and_then(|s| uuid::Uuid::parse_str(s).ok())
            .ok_or_else(|| ApiError::unauthorized("Invalid token"))?;
        match load_user(state, &sub.simple().to_string()).await? {
            Some(u) if u.is_active => Ok(u),
            _ => Err(ApiError::unauthorized("Unknown user")),
        }
    }
}

pub struct Household {
    pub id: String,
    pub name: String,
    pub role: String,
}

/// (household, role) for the caller; the legacy primary_user_id path
/// resolves to admin.
pub async fn household_membership(state: &SharedState, user: &User) -> ApiResult<Household> {
    let row = sqlx::query(
        "SELECT h.id, h.name, m.role FROM households h \
         JOIN household_members m ON m.household_id = h.id WHERE m.user_id = ? LIMIT 1",
    )
    .bind(&user.id)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(r) = row {
        return Ok(Household {
            id: r.get(0),
            name: r.get(1),
            role: r.get(2),
        });
    }
    let row = sqlx::query("SELECT id, name FROM households WHERE primary_user_id = ? LIMIT 1")
        .bind(&user.id)
        .fetch_optional(&state.pool)
        .await?;
    match row {
        Some(r) => Ok(Household {
            id: r.get(0),
            name: r.get(1),
            role: "admin".into(),
        }),
        None => Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "No household",
        )),
    }
}

pub async fn household_id(state: &SharedState, user: &User) -> ApiResult<String> {
    Ok(household_membership(state, user).await?.id)
}

/// Explicit ALLOW_REGISTRATION wins; otherwise only the first account.
pub async fn registration_open(state: &SharedState) -> ApiResult<bool> {
    if let Some(explicit) = state.cfg.allow_registration {
        return Ok(explicit);
    }
    let any: Option<String> = sqlx::query_scalar("SELECT id FROM users LIMIT 1")
        .fetch_optional(&state.pool)
        .await?;
    Ok(any.is_none())
}

/// A family member row, 404 ("Member not found") unless it belongs to the
/// caller's household (port of `deps.get_scoped_member`).
pub async fn scoped_member(
    state: &SharedState,
    user: &User,
    member_id: &str,
) -> ApiResult<sqlx::sqlite::SqliteRow> {
    let id = crate::validate::path_uuid("member_id", member_id)?;
    let hid = household_id(state, user).await?;
    sqlx::query("SELECT * FROM family_members WHERE id = ? AND household_id = ?")
        .bind(&id)
        .bind(&hid)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::not_found("Member not found"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_cookies_across_headers() {
        let mut h = HeaderMap::new();
        h.append("cookie", "a=1; access_token=tok".parse().unwrap());
        h.append("cookie", "refresh_token=r".parse().unwrap());
        assert_eq!(cookie(&h, ACCESS_COOKIE).as_deref(), Some("tok"));
        assert_eq!(cookie(&h, REFRESH_COOKIE).as_deref(), Some("r"));
        assert_eq!(cookie(&h, "nope"), None);
    }
}

