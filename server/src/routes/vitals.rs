//! Vitals time series (port of `app/routers/vitals.py`).

use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde_json::Value;

use crate::auth::{User, scoped_member};
use crate::db::to_db;
use crate::error::{ApiError, ApiResult};
use crate::model::{self, Out, Val, get_s};
use crate::validate::{Fields, JsonBody, Query, Str, datetime, enumv, float, int, path_uuid};
use crate::{SharedState, crypto};

pub const VITAL_TYPES: &[&str] = &[
    "blood_pressure", "blood_glucose", "weight", "height", "head_circumference",
    "temperature", "heart_rate", "spo2", "bmi", "hba1c",
];
const GLUCOSE_CONTEXTS: &[&str] = &["fasting", "post_prandial", "random"];

pub const COLS: &[(&str, Out)] = &[
    ("id", Out::Id),
    ("member_id", Out::Id),
    ("record_id", Out::Id),
    ("vital_type", Out::Text),
    ("value_num", Out::Float),
    ("value_secondary", Out::Float),
    ("unit", Out::Text),
    ("glucose_context", Out::Text),
    ("measured_at", Out::DateTime),
    ("source", Out::Text),
    ("created_at", Out::DateTime),
];

pub fn router() -> Router<SharedState> {
    Router::new().route("/", get(list_vitals).post(create_vital)).route("/{vital_id}", delete(delete_vital))
}

async fn list_vitals(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let mut q = Query::new(raw);
    let vital_type = q.get_raw("vital_type").filter(|v| !v.is_empty()).map(String::from);
    let since = q.opt("since", datetime).map(|d| to_db(d.dropped_tz()));
    let limit = q.opt("limit", int(None, Some(2000))).unwrap_or(500);
    q.finish()?;
    let m = scoped_member(&state, &user, &member_id).await?;
    let rows = sqlx::query(
        "SELECT * FROM vital_measurements WHERE member_id = ? \
         AND (? IS NULL OR vital_type = ?) AND (? IS NULL OR measured_at >= ?) \
         ORDER BY measured_at DESC LIMIT ?",
    )
    .bind(get_s(&m, "id"))
    .bind(&vital_type)
    .bind(&vital_type)
    .bind(&since)
    .bind(&since)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows.iter().map(|r| Value::Object(model::object(r, COLS, &state.cipher))).collect()))
}

async fn create_vital(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let mut f = Fields::new(&body);
    let vital_type = f.req("vital_type", enumv(VITAL_TYPES));
    let value_num = f.req("value_num", float(None, None));
    let value_secondary = f.opt("value_secondary", float(None, None));
    let unit = f.opt_str("unit", Str::max(20));
    let glucose_context = f.opt_enum("glucose_context", GLUCOSE_CONTEXTS);
    let measured_at = f.req("measured_at", datetime);
    let source = f.opt_str("source", Str::max(50));
    f.finish()?;
    let id = crypto::uuid_hex();
    let mut conn = state.pool.acquire().await?;
    model::insert(
        &mut conn,
        "vital_measurements",
        vec![
            ("id", id.clone().into()),
            ("member_id", get_s(&m, "id").into()),
            ("vital_type", vital_type.into()),
            ("value_num", value_num.into()),
            ("value_secondary", value_secondary.into()),
            ("unit", unit.into()),
            ("glucose_context", glucose_context.into()),
            ("measured_at", Val::Text(to_db(measured_at.expect("validated").dropped_tz()))),
            ("source", source.into()),
        ],
    )
    .await?;
    let row = model::fetch_by_id(&mut conn, "vital_measurements", &id).await?.expect("just inserted");
    Ok((StatusCode::CREATED, Json(Value::Object(model::object(&row, COLS, &state.cipher)))))
}

async fn delete_vital(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, vital_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let id = path_uuid("vital_id", &vital_id)?;
    let n = sqlx::query("DELETE FROM vital_measurements WHERE id = ? AND member_id = ?")
        .bind(&id)
        .bind(get_s(&m, "id"))
        .execute(&state.pool)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(ApiError::not_found("Vital not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}
