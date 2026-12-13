//! Provider directory (household-scoped) and per-member assignments with
//! UHID (port of `app/routers/providers.py`).

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;

use crate::auth::{User, household_id, scoped_member};
use crate::error::{ApiError, ApiResult};
use crate::model::{self, Out, Val, get_s};
use crate::validate::{Fields, JsonBody, Str, path_uuid, string, uuid};
use crate::{SharedState, crypto, db};

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list_providers).post(create_provider))
        .route("/{provider_id}", get(get_provider).patch(update_provider).delete(delete_provider))
}

pub fn member_router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list_assignments).post(assign_provider))
        .route("/{assignment_id}", patch(update_assignment).delete(unassign_provider))
}

const COLS: &[(&str, Out)] = &[
    ("id", Out::Id),
    ("name", Out::Text),
    ("specialty", Out::Text),
    ("hospital", Out::Text),
    ("phone", Out::Enc),
    ("notes", Out::Text),
    ("created_at", Out::DateTime),
];

/// (column, max length, encrypted) for the optional fields.
const OPTIONAL: &[(&str, usize, bool)] =
    &[("specialty", 120, false), ("hospital", 200, false), ("phone", 40, true), ("notes", 1000, false)];

fn provider_json(state: &SharedState, row: &SqliteRow) -> Value {
    Value::Object(model::object(row, COLS, &state.cipher))
}

async fn household_provider(state: &SharedState, user: &User, raw_id: &str, loc: &str) -> ApiResult<SqliteRow> {
    let id = path_uuid(loc, raw_id)?;
    provider_in_household(state, user, &id).await
}

pub async fn provider_in_household(state: &SharedState, user: &User, id_hex: &str) -> ApiResult<SqliteRow> {
    let hid = household_id(state, user).await?;
    sqlx::query("SELECT * FROM providers WHERE id = ? AND household_id = ?")
        .bind(id_hex)
        .bind(&hid)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::not_found("Provider not found"))
}

async fn list_providers(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hid = household_id(&state, &user).await?;
    let rows = sqlx::query("SELECT * FROM providers WHERE household_id = ? ORDER BY name")
        .bind(&hid)
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(rows.iter().map(|r| provider_json(&state, r)).collect()))
}

async fn create_provider(
    State(state): State<SharedState>,
    user: User,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let mut f = Fields::new(&body);
    let name = f.req_str("name", Str::range(1, 200));
    let mut cols: Vec<(&str, Val)> = Vec::new();
    for (col, max, enc) in OPTIONAL {
        let v = f.opt_str(col, Str::max(*max));
        cols.push((col, if *enc { state.cipher.encrypt_opt(v.as_deref()) } else { v }.into()));
    }
    f.finish()?;
    let id = crypto::uuid_hex();
    cols.extend([("id", id.clone().into()), ("household_id", household_id(&state, &user).await?.into()), ("name", name.into())]);
    let mut conn = state.pool.acquire().await?;
    model::insert(&mut conn, "providers", cols).await?;
    let row = model::fetch_by_id(&mut conn, "providers", &id).await?.expect("just inserted");
    Ok((StatusCode::CREATED, Json(provider_json(&state, &row))))
}

async fn get_provider(
    State(state): State<SharedState>,
    user: User,
    Path(provider_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let row = household_provider(&state, &user, &provider_id, "provider_id").await?;
    Ok(Json(provider_json(&state, &row)))
}

async fn update_provider(
    State(state): State<SharedState>,
    user: User,
    Path(provider_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let row = household_provider(&state, &user, &provider_id, "provider_id").await?;
    let id: String = row.get("id");
    let mut f = Fields::new(&body);
    let mut cols: Vec<(&str, Val)> = Vec::new();
    if f.has("name") {
        // NOT NULL column: null is a type error rather than a 500.
        cols.push(("name", f.req("name", string(Str::range(1, 200))).into()));
    }
    for (col, max, enc) in OPTIONAL {
        if f.has(col) {
            let v = f.opt_str(col, Str::max(*max));
            cols.push((col, if *enc { state.cipher.encrypt_opt(v.as_deref()) } else { v }.into()));
        }
    }
    f.finish()?;
    let mut conn = state.pool.acquire().await?;
    model::update(&mut conn, "providers", &id, cols).await?;
    let row = model::fetch_by_id(&mut conn, "providers", &id).await?.expect("exists");
    Ok(Json(provider_json(&state, &row)))
}

async fn delete_provider(
    State(state): State<SharedState>,
    user: User,
    Path(provider_id): Path<String>,
) -> ApiResult<StatusCode> {
    let row = household_provider(&state, &user, &provider_id, "provider_id").await?;
    let id: String = row.get("id");
    let mut tx = state.pool.begin().await?;
    // Foreign keys are off: null out links and drop assignments explicitly.
    for sql in [
        "UPDATE health_records SET provider_id = NULL WHERE provider_id = ?",
        "UPDATE appointments SET provider_id = NULL WHERE provider_id = ?",
        "DELETE FROM provider_assignments WHERE provider_id = ?",
        "DELETE FROM providers WHERE id = ?",
    ] {
        sqlx::query(sql).bind(&id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── assignments ───────────────────────────────────────────────────────

fn assignment_json(a: &SqliteRow, p: Option<&SqliteRow>) -> Value {
    json!({
        "id": db::api_id(&get_s(a, "id")),
        "provider_id": db::api_id(&get_s(a, "provider_id")),
        "provider_name": p.map(|p| get_s(p, "name")).unwrap_or_default(),
        "specialty": p.and_then(|p| model::get_opt(p, "specialty")),
        "hospital": p.and_then(|p| model::get_opt(p, "hospital")),
        "uhid": model::get_opt(a, "uhid"),
        "created_at": db::iso_z(&get_s(a, "created_at")),
    })
}

async fn list_assignments(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let member = scoped_member(&state, &user, &member_id).await?;
    let rows = sqlx::query(
        "SELECT a.id, a.provider_id, a.uhid, a.created_at, p.name, p.specialty, p.hospital \
         FROM provider_assignments a JOIN providers p ON p.id = a.provider_id \
         WHERE a.member_id = ? ORDER BY a.created_at, a.rowid",
    )
    .bind(get_s(&member, "id"))
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows.iter().map(|r| assignment_json(r, Some(r))).collect()))
}

async fn assign_provider(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let member = scoped_member(&state, &user, &member_id).await?;
    let mut f = Fields::new(&body);
    let provider_id = f.req("provider_id", uuid);
    let uhid = f.opt_str("uhid", Str::max(64));
    f.finish()?;
    let provider_id = provider_id.unwrap_or_default();
    let provider = provider_in_household(&state, &user, &provider_id).await?;
    let mid = get_s(&member, "id");
    let existing: Option<String> =
        sqlx::query_scalar("SELECT id FROM provider_assignments WHERE member_id = ? AND provider_id = ?")
            .bind(&mid)
            .bind(&provider_id)
            .fetch_optional(&state.pool)
            .await?;
    if existing.is_some() {
        return Err(ApiError::conflict("Provider already assigned to this member"));
    }
    let id = crypto::uuid_hex();
    let mut conn = state.pool.acquire().await?;
    model::insert(
        &mut conn,
        "provider_assignments",
        vec![("id", id.clone().into()), ("member_id", mid.into()), ("provider_id", provider_id.into()), ("uhid", uhid.into())],
    )
    .await?;
    let row = model::fetch_by_id(&mut conn, "provider_assignments", &id).await?.expect("just inserted");
    Ok((StatusCode::CREATED, Json(assignment_json(&row, Some(&provider)))))
}

async fn member_assignment(
    state: &SharedState,
    user: &User,
    member_id: &str,
    assignment_id: &str,
) -> ApiResult<SqliteRow> {
    let member = scoped_member(state, user, member_id).await?;
    let id = path_uuid("assignment_id", assignment_id)?;
    sqlx::query("SELECT * FROM provider_assignments WHERE id = ? AND member_id = ?")
        .bind(&id)
        .bind(get_s(&member, "id"))
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::not_found("Assignment not found"))
}

async fn update_assignment(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, assignment_id)): Path<(String, String)>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let a = member_assignment(&state, &user, &member_id, &assignment_id).await?;
    let mut f = Fields::new(&body);
    // AssignmentUpdate.uhid is assigned unconditionally (absent → None).
    let uhid = f.opt_str("uhid", Str::max(64));
    f.finish()?;
    let id = get_s(&a, "id");
    let mut conn = state.pool.acquire().await?;
    model::update(&mut conn, "provider_assignments", &id, vec![("uhid", uhid.into())]).await?;
    let a = model::fetch_by_id(&mut conn, "provider_assignments", &id).await?.expect("exists");
    let p = model::fetch_by_id(&mut conn, "providers", &get_s(&a, "provider_id")).await?;
    Ok(Json(assignment_json(&a, p.as_ref())))
}

async fn unassign_provider(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, assignment_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let a = member_assignment(&state, &user, &member_id, &assignment_id).await?;
    sqlx::query("DELETE FROM provider_assignments WHERE id = ?")
        .bind(get_s(&a, "id"))
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
