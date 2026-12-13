//! Auth routes (port of `app/routers/auth.py`): register, login, refresh,
//! logout, me. Refresh tokens are DB-backed by hash, single-use, rotated
//! within a family; replaying a rotated token revokes the whole family.

use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header::SET_COOKIE};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::Row;

use crate::auth::{REFRESH_COOKIE, User, cookie, load_user, registration_open};
use crate::error::{ApiError, ApiResult};
use crate::validate::{Fields, JsonBody, Str};
use crate::{SharedState, crypto, db};

/// Two tabs refreshing with one cookie is a benign race, not theft.
const REPLAY_GRACE_SECONDS: i64 = 30;

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/registration", get(registration_status))
        .route("/register", post(register))
        .route("/login", post(login))
        .route("/refresh", post(refresh))
        .route("/logout", post(logout))
        .route("/me", get(me))
}

fn set_cookie(name: &str, value: &str, max_age: i64, path: &str, secure: bool) -> HeaderValue {
    let secure = if secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{name}={value}; HttpOnly; Max-Age={max_age}; Path={path}; SameSite=strict{secure}"
    ))
    .expect("cookie values are token-safe")
}

fn delete_cookie(name: &str, path: &str) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{name}=\"\"; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path={path}; SameSite=lax"
    ))
    .expect("static cookie")
}

/// Mint access + refresh cookies; a new login starts a new family.
async fn issue(
    state: &SharedState,
    conn: &mut sqlx::SqliteConnection,
    user: &User,
    family_id: Option<String>,
) -> ApiResult<Response> {
    let access = crypto::create_access_token(
        &state.cfg.secret_key,
        &db::api_id(&user.id),
        state.cfg.access_token_minutes,
    );
    let refresh_value = format!("{}{}", crypto::uuid_hex(), crypto::uuid_hex());
    let expires =
        chrono::Utc::now().naive_utc() + chrono::Duration::days(state.cfg.refresh_token_days);
    sqlx::query(
        "INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(crypto::uuid_hex())
    .bind(&user.id)
    .bind(family_id.unwrap_or_else(crypto::uuid_hex))
    .bind(crypto::hash_refresh(&refresh_value))
    .bind(db::to_db(expires))
    .execute(&mut *conn)
    .await?;
    let secure = state.cfg.is_production();
    let mut headers = HeaderMap::new();
    headers.append(
        SET_COOKIE,
        set_cookie(
            "access_token",
            &access,
            state.cfg.access_token_minutes * 60,
            "/",
            secure,
        ),
    );
    headers.append(
        SET_COOKIE,
        set_cookie(
            REFRESH_COOKIE,
            &refresh_value,
            state.cfg.refresh_token_days * 86400,
            "/api/v1/auth",
            secure,
        ),
    );
    Ok((headers, Json(user.response())).into_response())
}

async fn registration_status(State(state): State<SharedState>) -> ApiResult<Json<Value>> {
    Ok(Json(json!({ "open": registration_open(&state).await? })))
}

fn username_ok(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

async fn register(
    State(state): State<SharedState>,
    JsonBody(body): JsonBody,
) -> ApiResult<Response> {
    // FastAPI resolves the registration dependency before validating the body.
    if !registration_open(&state).await? {
        return Err(ApiError::forbidden(
            "Registration is closed on this instance",
        ));
    }
    let mut f = Fields::new(&body);
    let username = f.req_str(
        "username",
        Str {
            pattern: Some(("^[a-zA-Z0-9_.-]+$", username_ok)),
            ..Str::range(3, 64)
        },
    );
    let password = f.req_str("password", Str::range(8, 128));
    let household_name = f.str_or("household_name", Str::max(120), "My Household");
    f.finish()?;

    let password_hash = tokio::task::spawn_blocking(move || crypto::hash_password(&password))
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;

    let mut tx = state.pool.begin().await?;
    let taken: Option<String> = sqlx::query_scalar("SELECT id FROM users WHERE username = ?")
        .bind(&username)
        .fetch_optional(&mut *tx)
        .await?;
    if taken.is_some() {
        return Err(ApiError::conflict("Username already taken"));
    }
    // The first account on an instance administers it (backups/restore).
    let first: Option<String> = sqlx::query_scalar("SELECT id FROM users LIMIT 1")
        .fetch_optional(&mut *tx)
        .await?;
    let user = User {
        id: crypto::uuid_hex(),
        username,
        role: if first.is_none() { "admin" } else { "user" }.into(),
        is_active: true,
    };
    sqlx::query(
        "INSERT INTO users (id, username, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)",
    )
    .bind(&user.id)
    .bind(&user.username)
    .bind(&password_hash)
    .bind(&user.role)
    .execute(&mut *tx)
    .await?;
    let household_id = crypto::uuid_hex();
    sqlx::query("INSERT INTO households (id, name, primary_user_id) VALUES (?, ?, ?)")
        .bind(&household_id)
        .bind(&household_name)
        .bind(&user.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO household_members (id, household_id, user_id, role) VALUES (?, ?, ?, 'admin')",
    )
    .bind(crypto::uuid_hex())
    .bind(&household_id)
    .bind(&user.id)
    .execute(&mut *tx)
    .await?;
    let response = issue(&state, &mut tx, &user, None).await?;
    tx.commit().await?;
    Ok(response)
}

async fn login(State(state): State<SharedState>, JsonBody(body): JsonBody) -> ApiResult<Response> {
    let mut f = Fields::new(&body);
    let username = f.req_str("username", Str::default());
    let password = f.req_str("password", Str::default());
    f.finish()?;

    // Per-IP limits don't stop guessing one account from many addresses.
    let key = format!("login:{}", username.to_lowercase());
    if let Err(retry_after) = state.login_limiter.check(&key) {
        return Err(ApiError::TooMany(
            "Too many sign-in attempts for this account. Try again shortly.".into(),
            retry_after,
        ));
    }

    let row = sqlx::query("SELECT id, password_hash FROM users WHERE username = ?")
        .bind(&username)
        .fetch_optional(&state.pool)
        .await?;
    let (user_id, hash) = match row {
        Some(r) => (Some(r.get::<String, _>(0)), r.get::<String, _>(1)),
        None => (None, state.dummy_hash.clone()),
    };
    let password_ok =
        tokio::task::spawn_blocking(move || crypto::verify_password(&password, &hash))
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    let user = match user_id {
        Some(id) if password_ok => load_user(&state, &id).await?,
        _ => None,
    };
    let Some(user) = user else {
        return Err(ApiError::unauthorized("Invalid credentials"));
    };
    if !user.is_active {
        return Err(ApiError::forbidden("Account disabled"));
    }
    let mut conn = state.pool.acquire().await?;
    issue(&state, &mut conn, &user, None).await
}

async fn revoke_family(
    conn: &mut sqlx::SqliteConnection,
    family: &str,
    now: &str,
) -> ApiResult<()> {
    sqlx::query(
        "UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL",
    )
    .bind(now)
    .bind(family)
    .execute(conn)
    .await?;
    Ok(())
}

async fn refresh(State(state): State<SharedState>, headers: HeaderMap) -> ApiResult<Response> {
    let Some(value) = cookie(&headers, REFRESH_COOKIE) else {
        return Err(ApiError::unauthorized("Missing refresh token"));
    };
    let token_hash = crypto::hash_refresh(&value);
    let now_dt = chrono::Utc::now().naive_utc();
    let now = db::to_db(now_dt);

    let mut tx = state.pool.begin().await?;
    // Rotate atomically: only one caller can flip revoked_at for a token.
    let rotated = sqlx::query(
        "UPDATE refresh_tokens SET revoked_at = ? \
         WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?",
    )
    .bind(&now)
    .bind(&token_hash)
    .bind(&now)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let row = sqlx::query(
        "SELECT id, user_id, family_id, revoked_at FROM refresh_tokens WHERE token_hash = ?",
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?;
    let row = match row {
        Some(row) if rotated == 1 => row,
        row => {
            if let Some(row) = row
                && let Some(revoked_at) = row
                    .get::<Option<String>, _>("revoked_at")
                    .and_then(|s| db::parse_db(&s))
                && (now_dt - revoked_at).num_seconds() > REPLAY_GRACE_SECONDS
            {
                let family = row
                    .get::<Option<String>, _>("family_id")
                    .unwrap_or_else(|| row.get("id"));
                revoke_family(&mut tx, &family, &now).await?;
                tx.commit().await?;
            }
            return Err(ApiError::unauthorized("Invalid refresh token"));
        }
    };
    let user = match load_user(&state, &row.get::<String, _>("user_id")).await? {
        Some(u) if u.is_active => u,
        _ => return Err(ApiError::unauthorized("Unknown user")),
    };
    let family = row
        .get::<Option<String>, _>("family_id")
        .unwrap_or_else(|| row.get("id"));
    let response = issue(&state, &mut tx, &user, Some(family)).await?;
    tx.commit().await?;
    Ok(response)
}

async fn logout(State(state): State<SharedState>, headers: HeaderMap) -> ApiResult<Response> {
    if let Some(value) = cookie(&headers, REFRESH_COOKIE) {
        let row = sqlx::query("SELECT id, family_id FROM refresh_tokens WHERE token_hash = ?")
            .bind(crypto::hash_refresh(&value))
            .fetch_optional(&state.pool)
            .await?;
        if let Some(row) = row {
            // End this session everywhere it was rotated to.
            let family = row
                .get::<Option<String>, _>("family_id")
                .unwrap_or_else(|| row.get("id"));
            let mut conn = state.pool.acquire().await?;
            revoke_family(&mut conn, &family, &db::now_db()).await?;
        }
    }
    let mut out = HeaderMap::new();
    out.append(SET_COOKIE, delete_cookie("access_token", "/"));
    out.append(SET_COOKIE, delete_cookie(REFRESH_COOKIE, "/api/v1/auth"));
    Ok((StatusCode::NO_CONTENT, out).into_response())
}

async fn me(user: User) -> Json<Value> {
    Json(user.response())
}
