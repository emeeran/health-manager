//! Condition episodes (problem list): CRUD, record/medication linking and
//! the condition page overview (port of `app/routers/conditions.py`).

use std::collections::{HashMap, HashSet};

use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::sqlite::SqliteRow;

use crate::auth::{User, scoped_member};
use crate::db::{api_id, iso_z};
use crate::error::{ApiError, ApiResult};
use crate::lab_trends::{analyte_name, build_series, suggest_tests};
use crate::model::{self, Val, get_opt, get_s};
use crate::routes::appointments::{responses as appointment_responses, upcoming_for_member};
use crate::routes::labs::{member_lab_rows, series_json};
use crate::validate::{Fields, JsonBody, Query, Str, date, enumv, list, path_uuid, string};
use crate::{SharedState, crypto, pyjson};

const STATUSES: &[&str] = &["active", "chronic", "resolved"];

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list_conditions).post(create_condition))
        .route("/{condition_id}", get(get_condition).patch(update_condition).delete(delete_condition))
        .route("/{condition_id}/overview", get(overview))
        .route("/{condition_id}/records/{record_id}", post(link_record).delete(unlink_record))
        .route("/{condition_id}/medications/{medication_id}", post(link_medication).delete(unlink_medication))
}

/// (tracked lab keys, chosen by the user?)
fn tracked(row: &SqliteRow) -> (Vec<String>, bool) {
    if let Some(raw) = get_opt(row, "tracked_labs")
        && let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&raw)
    {
        let keys = items.iter().map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string())).collect();
        return (keys, true);
    }
    (suggest_tests(&get_s(row, "name"), get_opt(row, "icd10_code").as_deref()), false)
}

async fn to_response(state: &SharedState, row: &SqliteRow) -> ApiResult<Value> {
    let (mid, cid) = (get_s(row, "member_id"), get_s(row, "id"));
    let records: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM health_records WHERE condition_id = ? AND member_id = ? AND is_deleted = 0",
    )
    .bind(&cid)
    .bind(&mid)
    .fetch_one(&state.pool)
    .await?;
    let medications: i64 = sqlx::query_scalar("SELECT count(*) FROM medications WHERE condition_id = ? AND member_id = ?")
        .bind(&cid)
        .bind(&mid)
        .fetch_one(&state.pool)
        .await?;
    let (labs, custom) = tracked(row);
    Ok(json!({
        "id": api_id(&cid),
        "member_id": api_id(&mid),
        "name": get_s(row, "name"),
        "icd10_code": get_opt(row, "icd10_code"),
        "status": get_s(row, "status"),
        "onset_date": get_opt(row, "onset_date"),
        "resolution_date": get_opt(row, "resolution_date"),
        "notes": state.cipher.decrypt_opt(get_opt(row, "notes")),
        "created_at": iso_z(&get_s(row, "created_at")),
        "record_count": records,
        "medication_count": medications,
        "tracked_labs": labs,
        "tracked_labs_custom": custom,
    }))
}

/// Course invariants as messages (None when they hold).
fn course_error(status: &str, onset: Option<&str>, resolution: Option<&str>) -> Option<&'static str> {
    if let (Some(r), Some(o)) = (resolution, onset)
        && r < o
    {
        return Some("resolution_date cannot precede onset_date");
    }
    if status == "resolved" && resolution.is_none() {
        return Some("resolved conditions require a resolution_date");
    }
    None
}

async fn list_conditions(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let mut q = Query::new(raw);
    let status = q.opt("status", enumv(STATUSES));
    q.finish()?;
    let m = scoped_member(&state, &user, &member_id).await?;
    let rows = sqlx::query(
        "SELECT * FROM condition_episodes WHERE member_id = ? AND (? IS NULL OR status = ?) ORDER BY created_at DESC",
    )
    .bind(get_s(&m, "id"))
    .bind(&status)
    .bind(&status)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in &rows {
        out.push(to_response(&state, r).await?);
    }
    Ok(Json(Value::Array(out)))
}

fn icd10() -> impl Fn(&Value) -> crate::validate::Conv<String> {
    string(Str::range(3, 10))
}

async fn create_condition(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let mut f = Fields::new(&body);
    let name = f.req_str("name", Str::range(1, 200));
    let icd = f.opt("icd10_code", icd10());
    let status = f.dflt("status", enumv(STATUSES)).unwrap_or_else(|| "active".into());
    let onset = f.opt("onset_date", date);
    let resolution = f.opt("resolution_date", date);
    let notes = f.opt_str("notes", Str::max(4000));
    let ok_so_far = f.raw("name").is_some();
    if ok_so_far && let Some(msg) = course_error(&status, onset.as_deref(), resolution.as_deref()) {
        // pydantic model_validator: a value_error on the whole body.
        f.error("value_error", &[json!("body")], format!("Value error, {msg}"), &body);
    }
    f.finish()?;
    let id = crypto::uuid_hex();
    let mut conn = state.pool.acquire().await?;
    model::insert(
        &mut conn,
        "condition_episodes",
        vec![
            ("id", id.clone().into()),
            ("member_id", get_s(&m, "id").into()),
            ("name", name.into()),
            ("icd10_code", icd.into()),
            ("status", status.into()),
            ("onset_date", onset.into()),
            ("resolution_date", resolution.into()),
            ("notes", state.cipher.encrypt_opt(notes.as_deref()).into()),
        ],
    )
    .await?;
    let row = model::fetch_by_id(&mut conn, "condition_episodes", &id).await?.expect("just inserted");
    drop(conn);
    Ok((StatusCode::CREATED, Json(to_response(&state, &row).await?)))
}

async fn scoped(state: &SharedState, user: &User, member_id: &str, condition_id: &str) -> ApiResult<(String, SqliteRow)> {
    let m = scoped_member(state, user, member_id).await?;
    let mid = get_s(&m, "id");
    let id = path_uuid("condition_id", condition_id)?;
    let row = sqlx::query("SELECT * FROM condition_episodes WHERE id = ? AND member_id = ?")
        .bind(&id)
        .bind(&mid)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::not_found("Condition not found"))?;
    Ok((mid, row))
}

async fn get_condition(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, condition_id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let (_, row) = scoped(&state, &user, &member_id, &condition_id).await?;
    Ok(Json(to_response(&state, &row).await?))
}

async fn update_condition(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, condition_id)): Path<(String, String)>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let (_, row) = scoped(&state, &user, &member_id, &condition_id).await?;
    let mut f = Fields::new(&body);
    let mut cols: Vec<(&str, Val)> = Vec::new();
    let mut status = get_s(&row, "status");
    let mut onset = get_opt(&row, "onset_date");
    let mut resolution = get_opt(&row, "resolution_date");
    if f.has("name") {
        cols.push(("name", f.req("name", string(Str::range(1, 200))).into()));
    }
    if f.has("icd10_code") {
        cols.push(("icd10_code", f.opt("icd10_code", icd10()).into()));
    }
    if f.has("status")
        && let Some(s) = f.req("status", enumv(STATUSES)) {
            status = s.clone();
            cols.push(("status", s.into()));
        }
    if f.has("onset_date") {
        onset = f.opt("onset_date", date);
        cols.push(("onset_date", onset.clone().into()));
    }
    if f.has("resolution_date") {
        resolution = f.opt("resolution_date", date);
        cols.push(("resolution_date", resolution.clone().into()));
    }
    if f.has("notes") {
        cols.push(("notes", state.cipher.encrypt_opt(f.opt_str("notes", Str::max(4000)).as_deref()).into()));
    }
    if f.has("tracked_labs") {
        // null → back to suggestions; a list (even empty) is the choice.
        let v = f.opt("tracked_labs", list(None, Some(30), string(Str::range(1, 220))));
        let stored = v.map(|keys| {
            let mut unique: Vec<String> = Vec::new();
            for k in keys {
                if !unique.contains(&k) {
                    unique.push(k);
                }
            }
            pyjson::dumps(&json!(unique), pyjson::DEFAULT)
        });
        cols.push(("tracked_labs", stored.into()));
    }
    f.finish()?;
    if let Some(msg) = course_error(&status, onset.as_deref(), resolution.as_deref()) {
        return Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, msg));
    }
    let id = get_s(&row, "id");
    let mut conn = state.pool.acquire().await?;
    model::update(&mut conn, "condition_episodes", &id, cols).await?;
    let row = model::fetch_by_id(&mut conn, "condition_episodes", &id).await?.expect("exists");
    drop(conn);
    Ok(Json(to_response(&state, &row).await?))
}

async fn delete_condition(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, condition_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let (_, row) = scoped(&state, &user, &member_id, &condition_id).await?;
    let id = get_s(&row, "id");
    let mut tx = state.pool.begin().await?;
    // Linked records/medications survive, unlinked.
    for sql in [
        "UPDATE health_records SET condition_id = NULL WHERE condition_id = ?",
        "UPDATE medications SET condition_id = NULL WHERE condition_id = ?",
        "DELETE FROM condition_episodes WHERE id = ?",
    ] {
        sqlx::query(sql).bind(&id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn overview(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, condition_id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let (mid, cond) = scoped(&state, &user, &member_id, &condition_id).await?;
    let cid = get_s(&cond, "id");
    let c = &state.cipher;
    let records = sqlx::query(
        "SELECT * FROM health_records WHERE member_id = ? AND condition_id = ? AND is_deleted = 0 \
         ORDER BY record_date DESC LIMIT 200",
    )
    .bind(&mid)
    .bind(&cid)
    .fetch_all(&state.pool)
    .await?;
    let medications =
        sqlx::query("SELECT * FROM medications WHERE member_id = ? AND condition_id = ? ORDER BY created_at DESC")
            .bind(&mid)
            .bind(&cid)
            .fetch_all(&state.pool)
            .await?;
    let labs = member_lab_rows(&state, &mid).await?;
    let all_series = build_series(&labs);
    let mut by_key: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, s) in all_series.iter().enumerate() {
        by_key.entry(s.key.clone()).or_default().push(i);
    }
    let (mut keys, custom) = tracked(&cond);
    if !custom {
        // Tests reported on this condition's own visits count as tracked.
        let record_ids: HashSet<String> = records.iter().map(|r| get_s(r, "id")).collect();
        let linked: Vec<_> =
            labs.iter().filter(|l| l.record_id.as_ref().is_some_and(|r| record_ids.contains(r))).cloned().collect();
        for s in build_series(&linked) {
            if !keys.contains(&s.key) {
                keys.push(s.key);
            }
        }
    }
    let name = |k: &str| by_key.get(k).map(|ix| all_series[ix[0]].name.clone()).unwrap_or_else(|| analyte_name(k));

    let mut available: Vec<&crate::lab_trends::TrendSeries> = Vec::new();
    {
        // {s.key: s for s in all_series}: last series per key, first-seen key order.
        let mut idx: HashMap<&str, usize> = HashMap::new();
        for s in &all_series {
            match idx.get(s.key.as_str()) {
                Some(&i) => available[i] = s,
                None => {
                    idx.insert(&s.key, available.len());
                    available.push(s);
                }
            }
        }
    }
    available.sort_by_key(|s| s.name.to_lowercase());

    let appts = upcoming_for_member(&state, &mid, 3).await?;
    Ok(Json(json!({
        "condition": to_response(&state, &cond).await?,
        "records": records.iter().map(|r| json!({
            "id": api_id(&get_s(r, "id")),
            "record_type": get_s(r, "record_type"),
            "record_date": get_s(r, "record_date"),
            "doctor_name": c.decrypt_opt(get_opt(r, "doctor_name")),
            "diagnosis": c.decrypt_opt(get_opt(r, "diagnosis")),
        })).collect::<Vec<_>>(),
        "medications": medications.iter().map(|m| json!({
            "id": api_id(&get_s(m, "id")),
            "medicine": get_s(m, "medicine"),
            "dosage": get_opt(m, "dosage"),
            "timing": get_opt(m, "timing"),
            "status": get_s(m, "status"),
            "start_date": get_opt(m, "start_date"),
            "end_date": get_opt(m, "end_date"),
        })).collect::<Vec<_>>(),
        "tracked_labs": keys.iter().map(|k| json!({ "key": k, "name": name(k), "has_data": by_key.contains_key(k) })).collect::<Vec<_>>(),
        "lab_trends": keys.iter().flat_map(|k| by_key.get(k).cloned().unwrap_or_default()).map(|i| series_json(&all_series[i])).collect::<Vec<_>>(),
        "available_labs": available.iter().map(|s| json!({ "key": s.key, "name": s.name, "has_data": true })).collect::<Vec<_>>(),
        "upcoming_appointments": appointment_responses(&state, &appts, None).await?,
    })))
}

async fn link_target(
    state: &SharedState,
    table: &'static str,
    member_id: &str,
    id: &str,
    not_found: &'static str,
) -> ApiResult<SqliteRow> {
    let extra = if table == "health_records" { " AND is_deleted = 0" } else { "" };
    sqlx::query(sqlx::AssertSqlSafe(format!("SELECT * FROM {table} WHERE id = ? AND member_id = ?{extra}")))
        .bind(id)
        .bind(member_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::not_found(not_found))
}

async fn set_condition(state: &SharedState, table: &'static str, id: &str, cid: Option<&str>) -> ApiResult<()> {
    let mut conn = state.pool.acquire().await?;
    model::update(&mut conn, table, id, vec![("condition_id", cid.map(String::from).into())]).await
}

async fn link(
    state: &SharedState,
    user: &User,
    member_id: &str,
    condition_id: &str,
    target_id: &str,
    target: (&'static str, &'static str, &'static str),
) -> ApiResult<StatusCode> {
    let (table, param, not_found) = target;
    let (mid, cond) = scoped(state, user, member_id, condition_id).await?;
    let tid = path_uuid(param, target_id)?;
    let row = link_target(state, table, &mid, &tid, not_found).await?;
    let cid = get_s(&cond, "id");
    if get_opt(&row, "condition_id").as_deref() != Some(cid.as_str()) {
        set_condition(state, table, &tid, Some(&cid)).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn unlink(
    state: &SharedState,
    user: &User,
    member_id: &str,
    condition_id: &str,
    target_id: &str,
    target: (&'static str, &'static str, &'static str),
    not_linked: &'static str,
) -> ApiResult<StatusCode> {
    let (table, param, not_found) = target;
    let m = scoped_member(state, user, member_id).await?;
    let cid = path_uuid("condition_id", condition_id)?;
    let tid = path_uuid(param, target_id)?;
    let row = link_target(state, table, &get_s(&m, "id"), &tid, not_found).await?;
    if get_opt(&row, "condition_id").as_deref() != Some(cid.as_str()) {
        return Err(ApiError::not_found(not_linked));
    }
    set_condition(state, table, &tid, None).await?;
    Ok(StatusCode::NO_CONTENT)
}

const RECORD: (&str, &str, &str) = ("health_records", "record_id", "Record not found");
const MEDICATION: (&str, &str, &str) = ("medications", "medication_id", "Medication not found");

async fn link_record(
    State(state): State<SharedState>,
    user: User,
    Path((m, c, r)): Path<(String, String, String)>,
) -> ApiResult<StatusCode> {
    link(&state, &user, &m, &c, &r, RECORD).await
}

async fn unlink_record(
    State(state): State<SharedState>,
    user: User,
    Path((m, c, r)): Path<(String, String, String)>,
) -> ApiResult<StatusCode> {
    unlink(&state, &user, &m, &c, &r, RECORD, "Record is not linked to this condition").await
}

async fn link_medication(
    State(state): State<SharedState>,
    user: User,
    Path((m, c, r)): Path<(String, String, String)>,
) -> ApiResult<StatusCode> {
    link(&state, &user, &m, &c, &r, MEDICATION).await
}

async fn unlink_medication(
    State(state): State<SharedState>,
    user: User,
    Path((m, c, r)): Path<(String, String, String)>,
) -> ApiResult<StatusCode> {
    unlink(&state, &user, &m, &c, &r, MEDICATION, "Medication is not linked to this condition").await
}
