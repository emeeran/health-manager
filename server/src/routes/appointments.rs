//! Appointments: per-member CRUD plus the household-wide upcoming list
//! (port of `app/routers/appointments.py`). Stored naive-UTC.

use std::collections::HashMap;

use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::sqlite::SqliteRow;

use crate::auth::{User, household_id, scoped_member};
use crate::db::{api_id, iso_z, now_db, to_db};
use crate::error::{ApiError, ApiResult};
use crate::model::{self, Val, get_opt, get_s};
use crate::routes::providers::provider_in_household;
use crate::validate::{Fields, JsonBody, Query, Str, datetime, enumv, int, path_uuid, string, uuid};
use crate::{SharedState, crypto};

const STATUSES: &[&str] = &["scheduled", "completed", "cancelled"];

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list_appointments).post(create_appointment))
        .route("/{appointment_id}", patch(update_appointment).delete(delete_appointment))
}

pub fn upcoming_router() -> Router<SharedState> {
    Router::new().route("/upcoming", get(upcoming))
}

/// `_responses`: provider names resolved in one query.
pub async fn responses(
    state: &SharedState,
    rows: &[SqliteRow],
    member_names: Option<&HashMap<String, String>>,
) -> ApiResult<Vec<Value>> {
    let mut providers: HashMap<String, String> = HashMap::new();
    for pid in rows.iter().filter_map(|a| get_opt(a, "provider_id")) {
        if !providers.contains_key(&pid)
            && let Some(name) = sqlx::query_scalar::<_, String>("SELECT name FROM providers WHERE id = ?")
                .bind(&pid)
                .fetch_optional(&state.pool)
                .await?
        {
            providers.insert(pid, name);
        }
    }
    let c = &state.cipher;
    Ok(rows
        .iter()
        .map(|a| {
            let mid = get_s(a, "member_id");
            let pid = get_opt(a, "provider_id");
            json!({
                "id": api_id(&get_s(a, "id")),
                "member_id": api_id(&mid),
                "member_name": member_names.and_then(|m| m.get(&mid).cloned()),
                "title": get_s(a, "title"),
                "scheduled_at": iso_z(&get_s(a, "scheduled_at")),
                "provider_id": pid.as_deref().map(api_id),
                "provider_name": pid.and_then(|p| providers.get(&p).cloned()),
                "location": c.decrypt_opt(get_opt(a, "location")),
                "notes": c.decrypt_opt(get_opt(a, "notes")),
                "status": get_s(a, "status"),
                "record_id": get_opt(a, "record_id").as_deref().map(api_id),
                "created_at": iso_z(&get_s(a, "created_at")),
            })
        })
        .collect())
}

/// Scheduled appointments of a member from `now` on, soonest first.
pub async fn upcoming_for_member(state: &SharedState, member_id: &str, limit: i64) -> ApiResult<Vec<SqliteRow>> {
    Ok(sqlx::query(
        "SELECT * FROM appointments WHERE member_id = ? AND status = 'scheduled' AND scheduled_at >= ? \
         ORDER BY scheduled_at LIMIT ?",
    )
    .bind(member_id)
    .bind(now_db())
    .bind(limit)
    .fetch_all(&state.pool)
    .await?)
}

async fn list_appointments(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let rows = sqlx::query("SELECT * FROM appointments WHERE member_id = ? ORDER BY scheduled_at LIMIT 500")
        .bind(get_s(&m, "id"))
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(Value::Array(responses(&state, &rows, None).await?)))
}

async fn create_appointment(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let mut f = Fields::new(&body);
    let title = f.req_str("title", Str::range(1, 200));
    let scheduled_at = f.req("scheduled_at", datetime);
    let provider_id = f.opt("provider_id", uuid);
    let location = f.opt_str("location", Str::max(300));
    let notes = f.opt_str("notes", Str::max(2000));
    f.finish()?;
    if let Some(pid) = &provider_id {
        provider_in_household(&state, &user, pid).await?;
    }
    let c = &state.cipher;
    let id = crypto::uuid_hex();
    let mut conn = state.pool.acquire().await?;
    model::insert(
        &mut conn,
        "appointments",
        vec![
            ("id", id.clone().into()),
            ("member_id", get_s(&m, "id").into()),
            ("scheduled_at", to_db(scheduled_at.expect("validated").as_utc()).into()),
            ("title", title.into()),
            ("provider_id", provider_id.into()),
            ("location", c.encrypt_opt(location.as_deref()).into()),
            ("notes", c.encrypt_opt(notes.as_deref()).into()),
            ("status", "scheduled".into()),
        ],
    )
    .await?;
    let row = model::fetch_by_id(&mut conn, "appointments", &id).await?.expect("just inserted");
    drop(conn);
    let out = responses(&state, std::slice::from_ref(&row), None).await?.remove(0);
    Ok((StatusCode::CREATED, Json(out)))
}

async fn scoped(state: &SharedState, user: &User, member_id: &str, appointment_id: &str) -> ApiResult<(String, SqliteRow)> {
    let m = scoped_member(state, user, member_id).await?;
    let mid = get_s(&m, "id");
    let id = path_uuid("appointment_id", appointment_id)?;
    let row = sqlx::query("SELECT * FROM appointments WHERE id = ? AND member_id = ?")
        .bind(&id)
        .bind(&mid)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::not_found("Appointment not found"))?;
    Ok((mid, row))
}

async fn update_appointment(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, appointment_id)): Path<(String, String)>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let (mid, row) = scoped(&state, &user, &member_id, &appointment_id).await?;
    let c = &state.cipher;
    let mut f = Fields::new(&body);
    let mut cols: Vec<(&str, Val)> = Vec::new();
    // title / scheduled_at / status: null means "leave unchanged".
    if let Some(t) = f.opt("title", string(Str::range(1, 200))) {
        cols.push(("title", t.into()));
    }
    if let Some(dt) = f.opt("scheduled_at", datetime) {
        cols.push(("scheduled_at", to_db(dt.as_utc()).into()));
        // Rescheduled: notify again before the new time.
        cols.push(("notified_at", Val::Null));
    }
    if let Some(s) = f.opt("status", enumv(STATUSES)) {
        cols.push(("status", s.into()));
    }
    let provider = f.has("provider_id").then(|| f.opt("provider_id", uuid));
    let record = f.has("record_id").then(|| f.opt("record_id", uuid));
    if f.has("location") {
        cols.push(("location", c.encrypt_opt(f.opt_str("location", Str::max(300)).as_deref()).into()));
    }
    if f.has("notes") {
        cols.push(("notes", c.encrypt_opt(f.opt_str("notes", Str::max(2000)).as_deref()).into()));
    }
    f.finish()?;
    if let Some(p) = provider {
        if let Some(pid) = &p {
            provider_in_household(&state, &user, pid).await?;
        }
        cols.push(("provider_id", p.into()));
    }
    if let Some(r) = record {
        if let Some(rid) = &r {
            let ok: Option<String> =
                sqlx::query_scalar("SELECT id FROM health_records WHERE id = ? AND member_id = ? AND is_deleted = 0")
                    .bind(rid)
                    .bind(&mid)
                    .fetch_optional(&state.pool)
                    .await?;
            if ok.is_none() {
                return Err(ApiError::not_found("Record not found"));
            }
        }
        cols.push(("record_id", r.into()));
    }
    let id = get_s(&row, "id");
    let mut conn = state.pool.acquire().await?;
    model::update(&mut conn, "appointments", &id, cols).await?;
    let row = model::fetch_by_id(&mut conn, "appointments", &id).await?.expect("exists");
    drop(conn);
    Ok(Json(responses(&state, std::slice::from_ref(&row), None).await?.remove(0)))
}

async fn delete_appointment(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, appointment_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let (_, row) = scoped(&state, &user, &member_id, &appointment_id).await?;
    sqlx::query("DELETE FROM appointments WHERE id = ?").bind(get_s(&row, "id")).execute(&state.pool).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Household members as id → name, in table order.
pub async fn household_members(state: &SharedState, user: &User) -> ApiResult<Vec<(String, String)>> {
    let hid = household_id(state, user).await?;
    Ok(sqlx::query("SELECT id, name FROM family_members WHERE household_id = ? ORDER BY rowid")
        .bind(&hid)
        .fetch_all(&state.pool)
        .await?
        .iter()
        .map(|r| (get_s(r, "id"), get_s(r, "name")))
        .collect())
}

/// Bind-list SQL helper: "?, ?, ?" for `n` values.
pub fn marks(n: usize) -> String {
    vec!["?"; n].join(", ")
}

async fn upcoming(State(state): State<SharedState>, user: User, RawQuery(raw): RawQuery) -> ApiResult<Json<Value>> {
    let mut q = Query::new(raw);
    let limit = q.opt("limit", int(Some(1), Some(50))).unwrap_or(10);
    q.finish()?;
    let members = household_members(&state, &user).await?;
    if members.is_empty() {
        return Ok(Json(json!([])));
    }
    let sql = format!(
        "SELECT * FROM appointments WHERE member_id IN ({}) AND status = 'scheduled' AND scheduled_at >= ? \
         ORDER BY scheduled_at LIMIT ?",
        marks(members.len())
    );
    let mut query = sqlx::query(sqlx::AssertSqlSafe(sql));
    for (id, _) in &members {
        query = query.bind(id);
    }
    let rows = query.bind(now_db()).bind(limit).fetch_all(&state.pool).await?;
    let names: HashMap<String, String> = members.into_iter().collect();
    Ok(Json(Value::Array(responses(&state, &rows, Some(&names)).await?)))
}
