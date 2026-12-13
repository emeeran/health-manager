//! Liveness, readiness (DB + storage probe) and the key-gated detail view.

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

use crate::SharedState;

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(liveness))
        .route("/ready", get(readiness))
        .route("/detail", get(detail))
}

async fn liveness() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

async fn readiness(State(state): State<SharedState>) -> (StatusCode, Json<Value>) {
    let db_ok = sqlx::query("SELECT 1").execute(&state.pool).await.is_ok();
    let probe = state.cfg.storage_path.join(".healthprobe");
    let storage_ok = std::fs::create_dir_all(&state.cfg.storage_path).is_ok()
        && std::fs::write(&probe, "ok").is_ok()
        && std::fs::remove_file(&probe).is_ok();
    if db_ok && storage_ok {
        (StatusCode::OK, Json(json!({ "status": "ready" })))
    } else {
        tracing::error!("readiness probe failed (db_ok={db_ok}, storage_ok={storage_ok})");
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "status": "unavailable" })),
        )
    }
}

async fn detail(State(state): State<SharedState>, headers: HeaderMap) -> (StatusCode, Json<Value>) {
    let expected = std::env::var("HEALTH_KEY").unwrap_or_default();
    let given = headers.get("x-health-key").and_then(|v| v.to_str().ok());
    if expected.is_empty() || given != Some(expected.as_str()) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "detail": "Not authorized to view health details" })),
        );
    }
    let mut counts = serde_json::Map::new();
    for (name, table) in [
        ("members", "family_members"),
        ("records", "health_records"),
        ("medications", "medications"),
        ("vitals", "vital_measurements"),
        ("attachments", "attachments"),
    ] {
        let sql = format!("SELECT count(*) FROM {table}");
        match sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(sql))
            .fetch_one(&state.pool)
            .await
        {
            Ok(n) => {
                counts.insert(name.into(), json!(n));
            }
            Err(e) => {
                tracing::error!("health detail collection failed: {e}");
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(json!({ "status": "degraded" })),
                );
            }
        }
    }
    (
        StatusCode::OK,
        Json(json!({
            "status": "ok",
            "app_env": state.cfg.app_env,
            "rate_limit_backend": "memory",
            "counts": counts,
        })),
    )
}
