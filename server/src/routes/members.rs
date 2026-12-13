//! Family member CRUD scoped to the caller's household (port of
//! `app/routers/members.py`), with the explicit member purge from
//! `app/services/delete_cleanup.py` (SQLite foreign keys are off).

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Map, Value, json};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;

use crate::auth::{User, household_id};
use crate::db::{api_id, iso_z};
use crate::error::{ApiError, ApiResult};
use crate::validate::{Fields, JsonBody, Str, path_uuid};
use crate::{SharedState, crypto};

pub const RELATIONSHIPS: &[&str] = &["self", "spouse", "child", "parent", "sibling", "other"];

#[derive(Clone, Copy)]
enum Kind {
    Text(Str),
    Date,
    Relationship,
}

struct Col {
    name: &'static str,
    kind: Kind,
    encrypted: bool,
    /// Accepted by MemberCreate (current_medications is update-only).
    on_create: bool,
}

const fn col(name: &'static str, kind: Kind, encrypted: bool) -> Col {
    Col {
        name,
        kind,
        encrypted,
        on_create: true,
    }
}

fn sex_ok(s: &str) -> bool {
    matches!(s, "male" | "female" | "other")
}

const SEX: Str = Str {
    min: None,
    max: None,
    pattern: Some(("^(male|female|other)$", sex_ok)),
};

/// Every writable column except `name`, in MemberResponse order.
const COLUMNS: &[Col] = &[
    col("relationship", Kind::Relationship, false),
    col("birth_date", Kind::Date, false),
    col("sex", Kind::Text(SEX), false),
    col("notes", Kind::Text(Str::max(2000)), false),
    col("phone", Kind::Text(Str::max(40)), true),
    col("address", Kind::Text(Str::max(500)), true),
    col("medical_history", Kind::Text(Str::max(5000)), true),
    col("family_medical_history", Kind::Text(Str::max(5000)), true),
    Col {
        name: "current_medications",
        kind: Kind::Text(Str::max(5000)),
        encrypted: true,
        on_create: false,
    },
    col("blood_group", Kind::Text(Str::max(8)), false),
    col("emergency_contact_name", Kind::Text(Str::max(120)), true),
    col("emergency_contact_phone", Kind::Text(Str::max(40)), true),
];

const NAME: Str = Str::range(1, 120);

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list_members).post(create_member))
        .route(
            "/{member_id}",
            get(get_member).patch(update_member).delete(delete_member),
        )
}

fn read_value(f: &mut Fields, c: &Col) -> Option<String> {
    match c.kind {
        Kind::Text(rule) => f.opt_str(c.name, rule),
        Kind::Date => f.opt_date(c.name),
        Kind::Relationship => f.opt_enum(c.name, RELATIONSHIPS),
    }
}

fn member_json(state: &SharedState, r: &SqliteRow) -> Value {
    let mut m = Map::new();
    m.insert("id".into(), json!(api_id(&r.get::<String, _>("id"))));
    m.insert(
        "household_id".into(),
        json!(api_id(&r.get::<String, _>("household_id"))),
    );
    m.insert("name".into(), json!(r.get::<String, _>("name")));
    for c in COLUMNS {
        let raw: Option<String> = r.get(c.name);
        let value = if c.encrypted {
            state.cipher.decrypt_opt(raw)
        } else {
            raw
        };
        m.insert(c.name.into(), json!(value));
    }
    m.insert(
        "created_at".into(),
        json!(iso_z(&r.get::<String, _>("created_at"))),
    );
    Value::Object(m)
}

/// Fetch a member, 404 unless it belongs to the caller's household.
async fn scoped(state: &SharedState, user: &User, member_id: &str) -> ApiResult<SqliteRow> {
    let id = path_uuid("member_id", member_id)?;
    let hid = household_id(state, user).await?;
    sqlx::query("SELECT * FROM family_members WHERE id = ? AND household_id = ?")
        .bind(&id)
        .bind(&hid)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::not_found("Member not found"))
}

async fn list_members(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hid = household_id(&state, &user).await?;
    let rows = sqlx::query(
        "SELECT * FROM family_members WHERE household_id = ? ORDER BY created_at, rowid",
    )
    .bind(&hid)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(Value::Array(
        rows.iter().map(|r| member_json(&state, r)).collect(),
    )))
}

async fn create_member(
    State(state): State<SharedState>,
    user: User,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let mut f = Fields::new(&body);
    let name = f.req_str("name", NAME);
    let values: Vec<(&Col, Option<String>)> = COLUMNS
        .iter()
        .filter(|c| c.on_create)
        .map(|c| (c, read_value(&mut f, c)))
        .collect();
    f.finish()?;

    let hid = household_id(&state, &user).await?;
    let id = crypto::uuid_hex();
    let names: Vec<&str> = values.iter().map(|(c, _)| c.name).collect();
    let sql = format!(
        "INSERT INTO family_members (id, household_id, name, {}) VALUES (?, ?, ?{})",
        names.join(", "),
        ", ?".repeat(names.len())
    );
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(&id)
        .bind(&hid)
        .bind(&name);
    for (c, v) in &values {
        let v = match (c.name, v) {
            ("relationship", None) => Some("self".to_string()),
            _ if c.encrypted => state.cipher.encrypt_opt(v.as_deref()),
            _ => v.clone(),
        };
        q = q.bind(v);
    }
    q.execute(&state.pool).await?;
    let row = sqlx::query("SELECT * FROM family_members WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok((StatusCode::CREATED, Json(member_json(&state, &row))))
}

async fn get_member(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let row = scoped(&state, &user, &member_id).await?;
    Ok(Json(member_json(&state, &row)))
}

async fn update_member(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let row = scoped(&state, &user, &member_id).await?;
    let id: String = row.get("id");

    let mut f = Fields::new(&body);
    let mut sets: Vec<(&str, Option<String>)> = Vec::new();
    // name/relationship are NOT NULL columns: an explicit null is invalid.
    for key in ["name", "relationship"] {
        if body.get(key) == Some(&Value::Null) {
            return Err(ApiError::Validation(vec![crate::error::err_entry(
                "string_type",
                &[json!("body"), json!(key)],
                "Input should be a valid string",
                &Value::Null,
            )]));
        }
    }
    if f.has("name") {
        let name = f.req_str("name", NAME);
        sets.push(("name", Some(name)));
    }
    for c in COLUMNS {
        if f.has(c.name) {
            let v = read_value(&mut f, c);
            let v = if c.encrypted {
                state.cipher.encrypt_opt(v.as_deref())
            } else {
                v
            };
            sets.push((c.name, v));
        }
    }
    f.finish()?;

    if !sets.is_empty() {
        let assignments: Vec<String> = sets.iter().map(|(n, _)| format!("{n} = ?")).collect();
        let sql = format!(
            "UPDATE family_members SET {} WHERE id = ?",
            assignments.join(", ")
        );
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql));
        for (_, v) in &sets {
            q = q.bind(v.clone());
        }
        q.bind(&id).execute(&state.pool).await?;
    }
    let row = sqlx::query("SELECT * FROM family_members WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(member_json(&state, &row)))
}

/// Tables whose rows belong to exactly one member and go with them.
const MEMBER_OWNED: &[&str] = &[
    "lab_results",
    "vital_measurements",
    "medications",
    "allergies",
    "condition_episodes",
    "appointments",
    "reminders",
    "provider_assignments",
];

async fn delete_member(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
) -> ApiResult<StatusCode> {
    let row = scoped(&state, &user, &member_id).await?;
    let id: String = row.get("id");
    let records = "SELECT id FROM health_records WHERE member_id = ?";

    let mut tx = state.pool.begin().await?;
    let files: Vec<(String, String)> = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT content_hash, file_path FROM attachments WHERE record_id IN ({records})"
    )))
    .bind(&id)
    .fetch_all(&mut *tx)
    .await?
    .iter()
    .map(|r| (r.get(0), r.get(1)))
    .collect();
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "DELETE FROM attachments WHERE record_id IN ({records})"
    )))
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    for table in MEMBER_OWNED {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "DELETE FROM {table} WHERE member_id = ?"
        )))
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("DELETE FROM health_records WHERE member_id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM family_members WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    // Commit before touching disk so a failed transaction keeps its files.
    tx.commit().await?;
    gc_unreferenced_files(&state, files).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Unlink stored files (and thumbnails) no attachment row references any
/// more; files are content-addressed and may be shared. Call after commit.
pub async fn gc_unreferenced_files(
    state: &SharedState,
    files: Vec<(String, String)>,
) -> ApiResult<usize> {
    let unique: std::collections::HashMap<String, String> = files.into_iter().collect();
    let mut removed = 0;
    for (content_hash, file_path) in unique {
        let still_used: Option<String> =
            sqlx::query_scalar("SELECT id FROM attachments WHERE content_hash = ? LIMIT 1")
                .bind(&content_hash)
                .fetch_optional(&state.pool)
                .await?;
        if still_used.is_some() {
            continue;
        }
        let root = &state.cfg.storage_path;
        for path in [
            root.join(&file_path),
            root.join("thumbnails").join(format!("{content_hash}.webp")),
        ] {
            match std::fs::remove_file(&path) {
                Ok(()) => removed += 1,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => removed += 1,
                Err(e) => tracing::warn!("Could not remove {}: {e}", path.display()),
            }
        }
    }
    Ok(removed)
}
