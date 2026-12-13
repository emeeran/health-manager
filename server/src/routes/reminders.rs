//! Reminder CRUD, scoped to the caller's household through the member
//! (port of `app/routers/reminders.py`). `remind_at` is stored with its
//! offset dropped, unconverted, exactly as SQLAlchemy does there.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde_json::Value;
use sqlx::sqlite::SqliteRow;

use crate::auth::{User, household_id, scoped_member};
use crate::db::to_db;
use crate::error::{ApiError, ApiResult};
use crate::model::{self, Out, Val, get_s};
use crate::validate::{Fields, JsonBody, Pattern, Str, boolean, datetime, path_uuid, string, uuid};
use crate::{SharedState, crypto};

fn repeat_ok(s: &str) -> bool {
    matches!(s, "none" | "daily" | "weekly" | "monthly")
}
const REPEAT: Pattern = ("^(none|daily|weekly|monthly)$", repeat_ok);
const REPEAT_RULE: Str = Str { pattern: Some(REPEAT), ..Str::ANY };

pub const COLS: &[(&str, Out)] = &[
    ("id", Out::Id),
    ("member_id", Out::Id),
    ("title", Out::Text),
    ("notes", Out::Text),
    ("remind_at", Out::DateTime),
    ("repeat", Out::Text),
    ("done", Out::Bool),
    ("created_at", Out::DateTime),
];

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list_reminders).post(create_reminder))
        .route("/{reminder_id}", patch(update_reminder).delete(delete_reminder))
}

fn to_json(state: &SharedState, r: &SqliteRow) -> Value {
    Value::Object(model::object(r, COLS, &state.cipher))
}

async fn list_reminders(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hid = household_id(&state, &user).await?;
    let rows = sqlx::query(
        "SELECT * FROM reminders WHERE member_id IN (SELECT id FROM family_members WHERE household_id = ?) \
         ORDER BY remind_at LIMIT 500",
    )
    .bind(&hid)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows.iter().map(|r| to_json(&state, r)).collect()))
}

async fn create_reminder(
    State(state): State<SharedState>,
    user: User,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let mut f = Fields::new(&body);
    let title = f.req_str("title", Str::range(1, 200));
    let member_id = f.req("member_id", uuid);
    let remind_at = f.req("remind_at", datetime);
    let repeat = f.str_or("repeat", REPEAT_RULE, "none");
    let notes = f.opt_str("notes", Str::max(2000));
    f.finish()?;
    let member_id = member_id.expect("validated");
    let m = scoped_member(&state, &user, &member_id).await?;
    let id = crypto::uuid_hex();
    let mut conn = state.pool.acquire().await?;
    model::insert(
        &mut conn,
        "reminders",
        vec![
            ("id", id.clone().into()),
            ("member_id", get_s(&m, "id").into()),
            ("title", title.into()),
            ("notes", notes.into()),
            ("remind_at", to_db(remind_at.expect("validated").dropped_tz()).into()),
            ("repeat", repeat.into()),
            ("done", false.into()),
        ],
    )
    .await?;
    let row = model::fetch_by_id(&mut conn, "reminders", &id).await?.expect("just inserted");
    Ok((StatusCode::CREATED, Json(to_json(&state, &row))))
}

/// 404 unless the reminder belongs to a member of the caller's household.
async fn scoped(state: &SharedState, user: &User, reminder_id: &str) -> ApiResult<String> {
    let id = path_uuid("reminder_id", reminder_id)?;
    let hid = household_id(state, user).await?;
    let found: Option<String> = sqlx::query_scalar(
        "SELECT r.id FROM reminders r JOIN family_members m ON m.id = r.member_id \
         WHERE r.id = ? AND m.household_id = ?",
    )
    .bind(&id)
    .bind(&hid)
    .fetch_optional(&state.pool)
    .await?;
    found.ok_or_else(|| ApiError::not_found("Reminder not found"))
}

async fn update_reminder(
    State(state): State<SharedState>,
    user: User,
    Path(reminder_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let mut f = Fields::new(&body);
    let mut cols: Vec<(&str, Val)> = Vec::new();
    // All NOT NULL: null leaves the column unchanged.
    if let Some(t) = f.opt("title", string(Str::range(1, 200))) {
        cols.push(("title", t.into()));
    }
    if let Some(dt) = f.opt("remind_at", datetime) {
        cols.push(("remind_at", to_db(dt.dropped_tz()).into()));
    }
    if let Some(r) = f.opt("repeat", string(REPEAT_RULE)) {
        cols.push(("repeat", r.into()));
    }
    if let Some(d) = f.opt("done", boolean) {
        cols.push(("done", d.into()));
    }
    f.finish()?;
    let id = scoped(&state, &user, &reminder_id).await?;
    let mut conn = state.pool.acquire().await?;
    model::update(&mut conn, "reminders", &id, cols).await?;
    let row = model::fetch_by_id(&mut conn, "reminders", &id).await?.expect("exists");
    Ok(Json(to_json(&state, &row)))
}

async fn delete_reminder(
    State(state): State<SharedState>,
    user: User,
    Path(reminder_id): Path<String>,
) -> ApiResult<StatusCode> {
    let id = scoped(&state, &user, &reminder_id).await?;
    sqlx::query("DELETE FROM reminders WHERE id = ?").bind(&id).execute(&state.pool).await?;
    Ok(StatusCode::NO_CONTENT)
}
