//! Allergies CRUD + allergen–medication conflicts (port of
//! `app/routers/allergies.py` and `services/allergy_service.py`).

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde_json::{Value, json};

use crate::auth::{User, scoped_member};
use crate::error::{ApiError, ApiResult};
use crate::model::{self, Out, Val, get_opt, get_s};
use crate::validate::{Fields, JsonBody, Pattern, Str, boolean, path_uuid, string};
use crate::{SharedState, crypto};

const MIN_SUBSTRING_LEN: usize = 5;

fn severity_ok(s: &str) -> bool {
    matches!(s, "mild" | "moderate" | "severe")
}
const SEVERITY: Pattern = ("^(mild|moderate|severe)$", severity_ok);

const COLS: &[(&str, Out)] = &[
    ("id", Out::Id),
    ("member_id", Out::Id),
    ("substance", Out::Enc),
    ("severity", Out::Text),
    ("reaction", Out::Enc),
    ("verified", Out::Bool),
    ("created_at", Out::DateTime),
];

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list_allergies).post(create_allergy))
        .route("/{allergy_id}", patch(update_allergy).delete(delete_allergy))
}

pub fn conflicts_router() -> Router<SharedState> {
    Router::new().route("/", get(allergy_conflicts))
}

fn to_json(state: &SharedState, r: &sqlx::sqlite::SqliteRow) -> Value {
    Value::Object(model::object(r, COLS, &state.cipher))
}

async fn list_allergies(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let rows = sqlx::query("SELECT * FROM allergies WHERE member_id = ? ORDER BY created_at ASC, rowid")
        .bind(get_s(&m, "id"))
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(rows.iter().map(|r| to_json(&state, r)).collect()))
}

async fn create_allergy(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let mut f = Fields::new(&body);
    let substance = f.req_str("substance", Str::range(1, 255));
    let severity = f.dflt("severity", string(Str { pattern: Some(SEVERITY), ..Str::ANY })).unwrap_or_else(|| "mild".into());
    let reaction = f.opt_str("reaction", Str::max(500));
    let verified = f.dflt("verified", boolean).unwrap_or(false);
    f.finish()?;
    let c = &state.cipher;
    let id = crypto::uuid_hex();
    let mut conn = state.pool.acquire().await?;
    model::insert(
        &mut conn,
        "allergies",
        vec![
            ("id", id.clone().into()),
            ("member_id", get_s(&m, "id").into()),
            ("substance", c.encrypt_opt(Some(substance.trim())).into()),
            ("severity", severity.into()),
            ("reaction", c.encrypt_opt(reaction.as_deref()).into()),
            ("verified", verified.into()),
        ],
    )
    .await?;
    let row = model::fetch_by_id(&mut conn, "allergies", &id).await?.expect("just inserted");
    Ok((StatusCode::CREATED, Json(to_json(&state, &row))))
}

async fn scoped_allergy(state: &SharedState, user: &User, member_id: &str, allergy_id: &str) -> ApiResult<String> {
    let m = scoped_member(state, user, member_id).await?;
    let id = path_uuid("allergy_id", allergy_id)?;
    let found: Option<String> = sqlx::query_scalar("SELECT id FROM allergies WHERE id = ? AND member_id = ?")
        .bind(&id)
        .bind(get_s(&m, "id"))
        .fetch_optional(&state.pool)
        .await?;
    found.ok_or_else(|| ApiError::not_found("Allergy not found"))
}

async fn update_allergy(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, allergy_id)): Path<(String, String)>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let id = scoped_allergy(&state, &user, &member_id, &allergy_id).await?;
    let c = &state.cipher;
    let mut f = Fields::new(&body);
    let mut cols: Vec<(&str, Val)> = Vec::new();
    // Null on these NOT NULL columns is a type error (Python would 500).
    if f.has("substance") {
        let v = f.req("substance", string(Str::range(1, 255)));
        cols.push(("substance", c.encrypt_opt(v.as_deref().map(str::trim)).into()));
    }
    if f.has("severity") {
        cols.push(("severity", f.req("severity", string(Str { pattern: Some(SEVERITY), ..Str::ANY })).into()));
    }
    if f.has("reaction") {
        cols.push(("reaction", c.encrypt_opt(f.opt_str("reaction", Str::max(500)).as_deref()).into()));
    }
    if f.has("verified") {
        cols.push(("verified", f.req("verified", boolean).unwrap_or(false).into()));
    }
    f.finish()?;
    let mut conn = state.pool.acquire().await?;
    model::update(&mut conn, "allergies", &id, cols).await?;
    let row = model::fetch_by_id(&mut conn, "allergies", &id).await?.expect("exists");
    Ok(Json(to_json(&state, &row)))
}

async fn delete_allergy(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, allergy_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let id = scoped_allergy(&state, &user, &member_id, &allergy_id).await?;
    sqlx::query("DELETE FROM allergies WHERE id = ?").bind(&id).execute(&state.pool).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Lowercase alphanumerics only.
pub fn normalize_drug_name(name: &str) -> String {
    name.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

fn contains(needle: &str, haystack: &str) -> bool {
    if needle.chars().count() < MIN_SUBSTRING_LEN { needle == haystack } else { haystack.contains(needle) }
}

/// [{allergy, severity, medication, matched_on}] for (substance, severity)
/// × medicine names.
pub fn find_conflicts(allergies: &[(String, Option<String>)], medicines: &[String]) -> Vec<Value> {
    let mut out = Vec::new();
    for (substance_raw, severity) in allergies {
        let substance = normalize_drug_name(substance_raw);
        if substance.is_empty() {
            continue;
        }
        let severity = severity.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| "mild".into());
        for med in medicines {
            let norm = normalize_drug_name(med);
            if !norm.is_empty() && contains(&substance, &norm) {
                out.push(json!({
                    "allergy": substance_raw, "severity": severity, "medication": med, "matched_on": "medicine_name",
                }));
            }
        }
    }
    out
}

pub async fn member_conflicts(state: &SharedState, member_id: &str) -> ApiResult<Vec<Value>> {
    let allergies = sqlx::query("SELECT substance, severity FROM allergies WHERE member_id = ? ORDER BY rowid")
        .bind(member_id)
        .fetch_all(&state.pool)
        .await?;
    let meds: Vec<String> =
        sqlx::query_scalar("SELECT medicine FROM medications WHERE member_id = ? AND status = 'active' ORDER BY rowid")
            .bind(member_id)
            .fetch_all(&state.pool)
            .await?;
    if allergies.is_empty() || meds.is_empty() {
        return Ok(Vec::new());
    }
    let allergies: Vec<(String, Option<String>)> = allergies
        .iter()
        .map(|r| (state.cipher.decrypt_opt(get_opt(r, "substance")).unwrap_or_default(), get_opt(r, "severity")))
        .collect();
    Ok(find_conflicts(&allergies, &meds))
}

async fn allergy_conflicts(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let m = scoped_member(&state, &user, &member_id).await?;
    Ok(Json(Value::Array(member_conflicts(&state, &get_s(&m, "id")).await?)))
}

#[cfg(test)]
mod tests {
    #[test]
    fn short_substances_match_exactly() {
        let allergies = vec![("As".to_string(), None), ("Penicillin".to_string(), Some("severe".into()))];
        let meds = vec!["Aspirin".to_string(), "Penicillin V 500".to_string(), "as".to_string()];
        let out = super::find_conflicts(&allergies, &meds);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0]["medication"], "as");
        assert_eq!(out[1]["severity"], "severe");
    }
}
