//! Lab results CRUD + trends (port of `app/routers/labs.py`) and the
//! read-only reference ranges (`app/routers/reference_ranges.py`).

use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::sqlite::SqliteRow;
use std::sync::LazyLock;

use crate::auth::{User, scoped_member};
use crate::db::api_id;
use crate::error::{ApiError, ApiResult};
use crate::lab_trends::{LabRow, TrendPoint, TrendSeries, build_series, round4};
use crate::model::{self, Out, get_f, get_opt, get_s};
use crate::validate::{Fields, JsonBody, Pattern, Query, Str, date, float, int, path_uuid};
use crate::{SharedState, crypto};

const COLS: &[(&str, Out)] = &[
    ("id", Out::Id),
    ("member_id", Out::Id),
    ("record_id", Out::Id),
    ("test_name", Out::Text),
    ("result", Out::Enc),
    ("units", Out::Text),
    ("ref_value", Out::Enc),
    ("note", Out::Enc),
    ("value_num", Out::Float),
    ("ref_low_num", Out::Float),
    ("ref_high_num", Out::Float),
    ("flag", Out::Text),
    ("record_date", Out::Date),
    ("created_at", Out::DateTime),
];

fn flag_ok(s: &str) -> bool {
    matches!(s, "low" | "normal" | "high")
}
const FLAG: Pattern = ("^(low|normal|high)$", flag_ok);

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list_labs).post(create_lab))
        .route("/trends", get(lab_trends))
        .route("/{lab_id}", delete(delete_lab))
}

pub fn reference_router() -> Router<SharedState> {
    Router::new().route("/", get(reference_ranges)).route("/bp-stage", get(bp_stage))
}

async fn list_labs(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let mut q = Query::new(raw);
    let limit = q.opt("limit", int(None, Some(1000))).unwrap_or(200);
    q.finish()?;
    let m = scoped_member(&state, &user, &member_id).await?;
    let rows = sqlx::query(
        "SELECT * FROM lab_results WHERE member_id = ? \
         ORDER BY record_date IS NULL, record_date DESC, created_at DESC LIMIT ?",
    )
    .bind(get_s(&m, "id"))
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows.iter().map(|r| Value::Object(model::object(r, COLS, &state.cipher))).collect()))
}

/// Lab rows of a member in table order, decrypted for the trend code.
pub async fn member_lab_rows(state: &SharedState, member_id: &str) -> ApiResult<Vec<LabRow>> {
    let rows = sqlx::query("SELECT * FROM lab_results WHERE member_id = ? ORDER BY rowid")
        .bind(member_id)
        .fetch_all(&state.pool)
        .await?;
    Ok(rows.iter().map(|r| lab_row(state, r)).collect())
}

fn lab_row(state: &SharedState, r: &SqliteRow) -> LabRow {
    let c = &state.cipher;
    LabRow {
        id: get_s(r, "id"),
        record_id: get_opt(r, "record_id"),
        test_name: get_s(r, "test_name"),
        result: c.decrypt_opt(get_opt(r, "result")),
        units: get_opt(r, "units"),
        ref_value: c.decrypt_opt(get_opt(r, "ref_value")),
        value_num: get_f(r, "value_num"),
        ref_low_num: get_f(r, "ref_low_num"),
        ref_high_num: get_f(r, "ref_high_num"),
        flag: get_opt(r, "flag"),
        record_date: get_opt(r, "record_date"),
    }
}

fn point_json(p: &TrendPoint) -> Value {
    json!({
        "date": p.date,
        "value": p.value,
        "flag": p.flag,
        "ref_low": p.ref_low,
        "ref_high": p.ref_high,
        "lab_id": api_id(&p.lab_id),
        "record_id": p.record_id.as_deref().map(api_id),
    })
}

/// `TrendSeriesResponse.from_series`.
pub fn series_json(s: &TrendSeries) -> Value {
    let points: Vec<Value> = s.points.iter().map(point_json).collect();
    let n = s.points.len();
    let latest = &s.points[n - 1];
    let previous = (n > 1).then(|| &s.points[n - 2]);
    json!({
        "key": s.key,
        "name": s.name,
        "unit": s.unit,
        "points": points,
        "latest": point_json(latest),
        "previous": previous.map(point_json),
        "change": previous.map(|p| round4(latest.value - p.value)),
    })
}

async fn lab_trends(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let q = Query::new(raw);
    let keys = q.get_raw("keys").map(String::from);
    let m = scoped_member(&state, &user, &member_id).await?;
    let mut series = build_series(&member_lab_rows(&state, &get_s(&m, "id")).await?);
    if let Some(keys) = keys.filter(|k| !k.is_empty()) {
        let wanted: std::collections::HashSet<&str> = keys.split(',').map(str::trim).filter(|k| !k.is_empty()).collect();
        series.retain(|s| wanted.contains(s.key.as_str()));
    }
    Ok(Json(series.iter().map(series_json).collect()))
}

async fn create_lab(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let mut f = Fields::new(&body);
    let test_name = f.req_str("test_name", Str::range(1, 200));
    let result = f.opt_str("result", Str::max(200));
    let units = f.opt_str("units", Str::max(50));
    let ref_value = f.opt_str("ref_value", Str::max(200));
    let value_num = f.opt("value_num", float(None, None));
    let ref_low_num = f.opt("ref_low_num", float(None, None));
    let ref_high_num = f.opt("ref_high_num", float(None, None));
    let flag = f.opt_str("flag", Str { pattern: Some(FLAG), ..Str::ANY });
    let record_date = f.opt("record_date", date);
    let note = f.opt_str("note", Str::max(2000));
    f.finish()?;
    let c = &state.cipher;
    let id = crypto::uuid_hex();
    let mut conn = state.pool.acquire().await?;
    model::insert(
        &mut conn,
        "lab_results",
        vec![
            ("id", id.clone().into()),
            ("member_id", get_s(&m, "id").into()),
            ("test_name", test_name.into()),
            ("result", c.encrypt_opt(result.as_deref()).into()),
            ("units", units.into()),
            ("ref_value", c.encrypt_opt(ref_value.as_deref()).into()),
            ("note", c.encrypt_opt(note.as_deref()).into()),
            ("value_num", value_num.into()),
            ("ref_low_num", ref_low_num.into()),
            ("ref_high_num", ref_high_num.into()),
            ("flag", flag.into()),
            ("record_date", record_date.into()),
        ],
    )
    .await?;
    let row = model::fetch_by_id(&mut conn, "lab_results", &id).await?.expect("just inserted");
    Ok((StatusCode::CREATED, Json(Value::Object(model::object(&row, COLS, &state.cipher)))))
}

async fn delete_lab(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, lab_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let id = path_uuid("lab_id", &lab_id)?;
    let n = sqlx::query("DELETE FROM lab_results WHERE id = ? AND member_id = ?")
        .bind(&id)
        .bind(get_s(&m, "id"))
        .execute(&state.pool)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(ApiError::not_found("Lab not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}

// ── reference ranges ──────────────────────────────────────────────────

/// Exported from `app/core/reference_ranges.all_ranges()`.
static RANGES: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../assets/reference_ranges.json")).expect("valid reference ranges")
});

/// The full reference-range table (`all_ranges()`).
pub fn reference_ranges_json() -> &'static Value {
    &RANGES
}

async fn reference_ranges(_user: User, RawQuery(raw): RawQuery) -> ApiResult<Json<Value>> {
    let q = Query::new(raw);
    let Some(section) = q.get_raw("type") else { return Ok(Json(RANGES.clone())) };
    match RANGES.get(section) {
        Some(v) => Ok(Json(json!({ section: v }))),
        None => Err(ApiError::not_found(format!("Unknown reference section: {section}"))),
    }
}

/// First band whose maxima hold (never the crisis band), else the last.
pub fn bp_stage_band(systolic: f64, diastolic: f64) -> Value {
    let bands = RANGES["blood_pressure"]["bands"].as_array().expect("bands");
    for band in bands {
        let ok = |k: &str, v: f64| band[k].as_f64().is_none_or(|max| v <= max);
        if ok("max_systolic", systolic) && ok("max_diastolic", diastolic) && band["label"] != "Hypertensive crisis" {
            return band.clone();
        }
    }
    bands.last().expect("bands").clone()
}

async fn bp_stage(_user: User, RawQuery(raw): RawQuery) -> ApiResult<Json<Value>> {
    let mut q = Query::new(raw);
    let s = q.req("systolic", float(None, None));
    let d = q.req("diastolic", float(None, None));
    q.finish()?;
    Ok(Json(bp_stage_band(s.unwrap_or_default(), d.unwrap_or_default())))
}

#[cfg(test)]
mod tests {
    #[test]
    fn bp_stages() {
        assert_eq!(super::bp_stage_band(118.0, 76.0)["label"], "Normal");
        assert_eq!(super::bp_stage_band(135.0, 85.0)["label"], "High BP (Stage 1)");
        assert_eq!(super::bp_stage_band(190.0, 85.0)["label"], "Hypertensive crisis");
    }
}
