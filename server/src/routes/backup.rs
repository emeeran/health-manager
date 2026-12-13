//! Backup endpoints: create, list, download, restore request, schedule
//! (port of `app/routers/backup.py`).

use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Map, Value, json};

use crate::auth::{User, household_membership};
use crate::backup::{self, BackupError};
use crate::error::{ApiError, ApiResult};
use crate::routes::database::require_instance_admin;
use crate::validate::{Fields, JsonBody, Str, enumv};
use crate::{SharedState, jobs, pyjson};

const RESTORE_QUEUED_MESSAGE: &str = "Restore queued. Restart the app to apply it — quit and reopen the desktop app, \
or restart the server. Your current data is kept as a safety copy.";

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/create", post(create))
        .route("/copy-status", get(copy_status))
        .route("/list", get(list))
        .route("/download/{filename}", get(download))
        .route("/schedule", get(get_schedule).put(put_schedule))
        .route("/restore-request", post(restore_request).delete(cancel_restore))
        .route("/restore-status", get(restore_status))
}

fn api_err(e: BackupError) -> ApiError {
    match e {
        BackupError::Invalid(m) => ApiError::new(StatusCode::BAD_REQUEST, m),
        BackupError::NotFound => ApiError::not_found("Backup not found"),
        BackupError::Io(m) => ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, m),
    }
}

async fn create(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    require_instance_admin(&user)?;
    let path = backup::create_backup(&state.cfg, &state.cipher).await.map_err(api_err)?;
    let copied = jobs::copy_backup_offsite(&state, &path).await;
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Json(json!({ "filename": name, "size_bytes": size, "copied": copied })))
}

async fn copy_status(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    require_instance_admin(&user)?;
    let st = backup::read_state(&state.cfg);
    let get = |k: &str| st.get(k).cloned().unwrap_or(Value::Null);
    Ok(Json(json!({
        "copy_dir": state.cfg.backup_copy_dir.as_ref().map(|p| p.to_string_lossy().into_owned()),
        "last_copy_at": get("last_copy_at"),
        "last_copy_archive": get("last_copy_archive"),
        "last_copy_error": get("last_copy_error"),
        "last_copy_error_at": get("last_copy_error_at"),
    })))
}

async fn list(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    require_instance_admin(&user)?;
    Ok(Json(Value::Array(backup::list_backups(&state.cfg))))
}

async fn download(State(state): State<SharedState>, user: User, Path(filename): Path<String>) -> ApiResult<Response> {
    require_instance_admin(&user)?;
    let data = backup::read_backup(&state.cfg, &state.cipher, &filename).map_err(api_err)?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{filename}\"")),
        ],
        data,
    )
        .into_response())
}

/// settings_json parsed, preserving unknown keys.
fn settings_of(raw: Option<String>) -> Map<String, Value> {
    raw.filter(|s| !s.is_empty())
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

async fn household_settings(state: &SharedState, hid: &str) -> ApiResult<Map<String, Value>> {
    let raw: Option<String> = sqlx::query_scalar("SELECT settings_json FROM households WHERE id = ?")
        .bind(hid)
        .fetch_optional(&state.pool)
        .await?
        .flatten();
    Ok(settings_of(raw))
}

async fn get_schedule(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hh = household_membership(&state, &user).await?;
    let settings = household_settings(&state, &hh.id).await?;
    let schedule = settings
        .get("backup_schedule")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "off" | "daily" | "weekly"))
        .unwrap_or("daily");
    Ok(Json(json!({ "schedule": schedule })))
}

async fn put_schedule(State(state): State<SharedState>, user: User, JsonBody(body): JsonBody) -> ApiResult<Json<Value>> {
    let mut f = Fields::new(&body);
    let schedule = f.req("schedule", enumv(&["off", "daily", "weekly"]));
    f.finish()?;
    let hh = household_membership(&state, &user).await?;
    if hh.role != "admin" {
        return Err(ApiError::forbidden("Household admin role required"));
    }
    let schedule = schedule.expect("validated");
    let mut settings = household_settings(&state, &hh.id).await?;
    settings.insert("backup_schedule".into(), json!(schedule));
    sqlx::query("UPDATE households SET settings_json = ? WHERE id = ?")
        .bind(pyjson::dumps(&Value::Object(settings), pyjson::DEFAULT))
        .bind(&hh.id)
        .execute(&state.pool)
        .await?;
    Ok(Json(json!({ "schedule": schedule })))
}

async fn restore_request(
    State(state): State<SharedState>,
    user: User,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let mut f = Fields::new(&body);
    let filename = f.req_str("filename", Str::ANY);
    f.finish()?;
    require_instance_admin(&user)?;
    backup::request_restore(&state.cfg, &filename).map_err(api_err)?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "message": RESTORE_QUEUED_MESSAGE }))))
}

async fn restore_status(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    require_instance_admin(&user)?;
    Ok(Json(json!({
        "pending": backup::pending_restore(&state.cfg),
        "last_result": backup::last_restore_result(&state.cfg),
    })))
}

async fn cancel_restore(State(state): State<SharedState>, user: User) -> ApiResult<StatusCode> {
    require_instance_admin(&user)?;
    if !backup::cancel_restore(&state.cfg) {
        return Err(ApiError::not_found("No restore is pending"));
    }
    Ok(StatusCode::NO_CONTENT)
}
