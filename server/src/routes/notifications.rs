//! In-app notifications: list, unread count, mark read (port of
//! `app/routers/notifications.py` + `services/notifications.py`).
//! `user_id` NULL targets everyone in the household.

use axum::extract::{Path, RawQuery, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};

use crate::auth::{User, household_id};
use crate::db::{api_id, now_db};
use crate::error::{ApiError, ApiResult};
use crate::model::{get_opt, get_s, iso_naive};
use crate::validate::{Query, int, path_uuid};
use crate::{SharedState, crypto};

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list))
        .route("/unread-count", get(unread))
        .route("/read-all", post(read_all))
        .route("/{notification_id}/read", post(mark_read))
}

const VISIBLE: &str = "household_id = ? AND (user_id IS NULL OR user_id = ?)";

/// Create a notification (title/body encrypted). Used by scheduler jobs.
pub async fn create(
    state: &SharedState,
    household_id: &str,
    title: &str,
    body: Option<&str>,
    user_id: Option<&str>,
) -> ApiResult<()> {
    let c = &state.cipher;
    sqlx::query(
        "INSERT INTO notifications (id, household_id, user_id, title_encrypted, body_encrypted) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(crypto::uuid_hex())
    .bind(household_id)
    .bind(user_id)
    .bind(c.encrypt_opt(Some(title)).unwrap_or_default())
    .bind(c.encrypt_opt(body))
    .execute(&state.pool)
    .await?;
    Ok(())
}

async fn unread_count(state: &SharedState, hid: &str, uid: &str) -> ApiResult<i64> {
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT count(*) FROM notifications WHERE {VISIBLE} AND read_at IS NULL"
    )))
    .bind(hid)
    .bind(uid)
    .fetch_one(&state.pool)
    .await?)
}

async fn list(State(state): State<SharedState>, user: User, RawQuery(raw): RawQuery) -> ApiResult<Json<Value>> {
    let mut q = Query::new(raw);
    let limit = q.opt("limit", int(None, None)).unwrap_or(50).min(200);
    q.finish()?;
    let hid = household_id(&state, &user).await?;
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT * FROM notifications WHERE {VISIBLE} ORDER BY created_at DESC LIMIT ?"
    )))
    .bind(&hid)
    .bind(&user.id)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    let c = &state.cipher;
    let items: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": api_id(&get_s(r, "id")),
                "title": c.decrypt_opt(get_opt(r, "title_encrypted")).unwrap_or_default(),
                "body": c.decrypt_opt(get_opt(r, "body_encrypted")).unwrap_or_default(),
                "read": get_opt(r, "read_at").is_some(),
                "created_at": iso_naive(&get_s(r, "created_at")),
            })
        })
        .collect();
    Ok(Json(json!({ "items": items, "unread": unread_count(&state, &hid, &user.id).await? })))
}

async fn unread(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hid = household_id(&state, &user).await?;
    Ok(Json(json!({ "unread": unread_count(&state, &hid, &user.id).await? })))
}

async fn read_all(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hid = household_id(&state, &user).await?;
    let marked = sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE notifications SET read_at = ? WHERE {VISIBLE} AND read_at IS NULL"
    )))
    .bind(now_db())
    .bind(&hid)
    .bind(&user.id)
    .execute(&state.pool)
    .await?
    .rows_affected();
    Ok(Json(json!({ "marked": marked })))
}

async fn mark_read(
    State(state): State<SharedState>,
    user: User,
    Path(notification_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = path_uuid("notification_id", &notification_id)?;
    let hid = household_id(&state, &user).await?;
    let found: Option<String> =
        sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT id FROM notifications WHERE id = ? AND {VISIBLE}")))
            .bind(&id)
            .bind(&hid)
            .bind(&user.id)
            .fetch_optional(&state.pool)
            .await?;
    if found.is_none() {
        return Err(ApiError::not_found("Notification not found"));
    }
    sqlx::query("UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL")
        .bind(now_db())
        .bind(&id)
        .execute(&state.pool)
        .await?;
    Ok(Json(json!({ "ok": true })))
}
