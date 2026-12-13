//! Database integrity card (port of `app/routers/database.py` and
//! `services/database_maintenance.py`). The scan is read-only and open to
//! any user; repair is instance-admin only (it is instance-wide).

use std::time::Instant;

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Map, Value, json};

use crate::SharedState;
use crate::auth::User;
use crate::error::{ApiError, ApiResult};
use crate::routes::members::gc_unreferenced_files;

const MEMBER_FK_TABLES: &[&str] = &[
    "health_records",
    "vital_measurements",
    "lab_results",
    "medications",
    "allergies",
    "condition_episodes",
    "reminders",
    "appointments",
    "provider_assignments",
];

const FK_CHECKS: &[(&str, &str, &str)] = &[
    ("attachments", "record_id", "health_records"),
    ("lab_results", "record_id", "health_records"),
    ("medications", "record_id", "health_records"),
    ("vital_measurements", "record_id", "health_records"),
    ("medications", "condition_id", "condition_episodes"),
    ("health_records", "condition_id", "condition_episodes"),
    ("health_records", "provider_id", "providers"),
    ("appointments", "provider_id", "providers"),
    ("appointments", "record_id", "health_records"),
    ("provider_assignments", "provider_id", "providers"),
];

const DELETE_WHEN_DANGLING: &[(&str, &str)] = &[("attachments", "record_id"), ("provider_assignments", "provider_id")];

const ATTACHMENT_SAMPLE_LIMIT: i64 = 25;

pub fn router() -> Router<SharedState> {
    Router::new().route("/integrity", get(integrity)).route("/repair-orphans", post(repair))
}

pub fn require_instance_admin(user: &User) -> ApiResult<()> {
    if user.role != "admin" {
        return Err(ApiError::forbidden("Instance admin required"));
    }
    Ok(())
}

fn q(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

fn dangling(column: &str, target: &str) -> String {
    let (c, g) = (q(column), q(target));
    format!("{c} IS NOT NULL AND {c} NOT IN (SELECT id FROM {g})")
}

async fn count_orphans(state: &SharedState, table: &str, column: &str, target: &str) -> ApiResult<Value> {
    let (t, c, g) = (q(table), q(column), q(target));
    let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT count(*) FROM {t} LEFT JOIN {g} ON {g}.id = {t}.{c} WHERE {t}.{c} IS NOT NULL AND {g}.id IS NULL"
    )))
    .fetch_one(&state.pool)
    .await?;
    Ok(json!({ "table": table, "column": column, "references": target, "count": count }))
}

async fn integrity(State(state): State<SharedState>, _user: User) -> ApiResult<Json<Value>> {
    let started = Instant::now();
    let mut notes: Vec<String> = Vec::new();
    let integrity: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check").fetch_all(&state.pool).await?;
    let ok = integrity == ["ok"];
    if !ok {
        notes.push("Structural integrity check reported problems — review the messages below.".into());
    }
    let mut orphans = Vec::new();
    for table in MEMBER_FK_TABLES {
        orphans.push(count_orphans(&state, table, "member_id", "family_members").await?);
    }
    for (table, column, target) in FK_CHECKS {
        orphans.push(count_orphans(&state, table, column, target).await?);
    }
    let paths: Vec<String> = sqlx::query_scalar("SELECT file_path FROM attachments LIMIT ?")
        .bind(ATTACHMENT_SAMPLE_LIMIT)
        .fetch_all(&state.pool)
        .await?;
    let missing: Vec<&String> = paths.iter().filter(|p| !state.cfg.storage_path.join(p).exists()).collect();
    if !missing.is_empty() {
        notes.push(format!("{} sampled attachment file(s) are missing from storage.", missing.len()));
    }
    let orphan_count: i64 = orphans.iter().filter_map(|o| o["count"].as_i64()).sum();
    Ok(Json(json!({
        "ok": ok,
        "engine": "sqlite",
        "integrity_check": integrity,
        "orphans": orphans,
        "orphan_count": orphan_count,
        "attachment_check": {
            "checked": paths.len(),
            "missing": missing.len(),
            "missing_paths": missing.iter().take(5).collect::<Vec<_>>(),
            "sample_limit": ATTACHMENT_SAMPLE_LIMIT,
        },
        "duration_ms": started.elapsed().as_millis() as i64,
        "notes": notes,
    })))
}

async fn repair(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    require_instance_admin(&user)?;
    let mut tx = state.pool.begin().await?;
    let files: Vec<(String, String)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT content_hash, file_path FROM attachments WHERE {} OR record_id IN \
         (SELECT id FROM health_records WHERE {})",
        dangling("record_id", "health_records"),
        dangling("member_id", "family_members"),
    )))
    .fetch_all(&mut *tx)
    .await?;
    let mut deleted = Map::new();
    let mut nulled = Map::new();
    for table in MEMBER_FK_TABLES {
        let n = sqlx::query(sqlx::AssertSqlSafe(format!(
            "DELETE FROM {} WHERE {}",
            q(table),
            dangling("member_id", "family_members")
        )))
        .execute(&mut *tx)
        .await?
        .rows_affected();
        deleted.insert(table.to_string(), json!(n));
    }
    for (table, column, target) in FK_CHECKS {
        let wh = dangling(column, target);
        if DELETE_WHEN_DANGLING.contains(&(table, column)) {
            let n = sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {} WHERE {wh}", q(table))))
                .execute(&mut *tx)
                .await?
                .rows_affected();
            let prev = deleted.get(*table).and_then(Value::as_u64).unwrap_or(0);
            deleted.insert(table.to_string(), json!(prev + n));
        } else {
            let n = sqlx::query(sqlx::AssertSqlSafe(format!("UPDATE {} SET {} = NULL WHERE {wh}", q(table), q(column))))
                .execute(&mut *tx)
                .await?
                .rows_affected();
            nulled.insert(format!("{table}.{column}"), json!(n));
        }
    }
    tx.commit().await?;
    let removed = gc_unreferenced_files(&state, files).await?;
    let total: u64 = deleted.values().chain(nulled.values()).filter_map(Value::as_u64).sum();
    Ok(Json(json!({ "deleted": deleted, "nulled": nulled, "files_removed": removed, "total": total })))
}
