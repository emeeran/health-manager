//! Health record CRUD scoped through the member's household (port of
//! `app/routers/records.py`), with the visit autofill (`visit_link.py`),
//! clinical-data normalization (`clinical_data.py`) and dedup/merge
//! (`dedup_service.py`).

use std::collections::{HashMap, HashSet};

use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::sqlite::SqliteRow;

use crate::auth::{User, household_id, scoped_member};
use crate::db::{api_id, iso_z};
use crate::error::{ApiError, ApiResult};
use crate::model::{self, Val, get_opt, get_s};
use crate::pyjson::{self, CANONICAL, DEFAULT};
use crate::validate::{Fields, JsonBody, Query, Str, date, dict, enumv, int, list, path_uuid, string, time, time_db, uuid};
use crate::{SharedState, crypto};

pub const RECORD_TYPES: &[&str] = &["doctor_visit", "eye_checkup", "lab_test", "other"];
const VISIT_LINK_DAYS: i64 = 7;
const DATE_PROXIMITY_DAYS: i64 = 3;
const CONTENT_SIMILARITY_THRESHOLD: f64 = 0.5;

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list_records).post(create_record))
        .route("/duplicates", get(list_duplicates))
        .route("/delete-many", post(delete_many))
        .route("/count/all", get(count_records))
        .route("/check-filenames", post(check_filenames))
        .route("/{record_id}", get(get_record).patch(update_record).delete(delete_record))
        .route("/{record_id}/merge", post(merge_record))
}

// ── clinical data ─────────────────────────────────────────────────────

const OBJECT_SECTIONS: &[&str] = &["medications", "imaging", "screenings", "labs", "vitals"];

/// Keep extracted sections homogeneous: strings in object sections move to
/// "advice", empty lists are dropped.
pub fn normalize_clinical_data(data: &Map<String, Value>) -> Map<String, Value> {
    let mut changed = Map::new();
    let mut misplaced: Vec<Value> = Vec::new();
    for (key, value) in data {
        match value {
            Value::Array(items) if OBJECT_SECTIONS.contains(&key.as_str()) => {
                let objects: Vec<Value> = items.iter().filter(|v| v.is_object()).cloned().collect();
                if !objects.is_empty() {
                    changed.insert(key.clone(), Value::Array(objects));
                }
                misplaced.extend(items.iter().filter(|v| v.is_string()).cloned());
            }
            Value::Array(items) => {
                if !items.is_empty() {
                    changed.insert(key.clone(), value.clone());
                }
            }
            _ => {
                changed.insert(key.clone(), value.clone());
            }
        }
    }
    if !misplaced.is_empty() {
        let mut advice = match changed.get("advice") {
            Some(Value::Array(a)) => a.clone(),
            _ => Vec::new(),
        };
        advice.extend(misplaced);
        changed.insert("advice".into(), Value::Array(advice));
    }
    changed
}

/// SHA-256 over the canonical payload, byte-identical to the Python one.
pub fn compute_content_hash(record_type: &str, record_date: &str, clinical: &Value) -> String {
    let clinical = match clinical {
        Value::Object(m) => {
            Value::Object(m.iter().filter(|(k, _)| *k != "consolidated_report").map(|(k, v)| (k.clone(), v.clone())).collect())
        }
        other => other.clone(),
    };
    let payload = json!({ "record_type": record_type, "record_date": record_date, "clinical_data": clinical });
    let canonical = pyjson::dumps(&payload, CANONICAL);
    Sha256::digest(canonical.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

// ── response ──────────────────────────────────────────────────────────

struct Rec {
    row: SqliteRow,
    /// Decrypted clinical_data text.
    clinical: Option<String>,
}

impl Rec {
    fn new(state: &SharedState, row: SqliteRow) -> Self {
        let clinical = state.cipher.decrypt_opt(get_opt(&row, "clinical_data"));
        Rec { row, clinical }
    }
    fn s(&self, col: &str) -> String {
        get_s(&self.row, col)
    }
    fn opt(&self, col: &str) -> Option<String> {
        get_opt(&self.row, col)
    }
}

const ATTACHMENT_SQL: &str = "SELECT * FROM attachments WHERE record_id = ? ORDER BY rowid";

pub fn attachment_json(state: &SharedState, a: &SqliteRow) -> Value {
    json!({
        "id": api_id(&get_s(a, "id")),
        "file_path": get_s(a, "file_path"),
        "content_hash": get_s(a, "content_hash"),
        "file_size": model::cell(a, "file_size", model::Out::Int, &state.cipher),
        "mime": get_s(a, "mime"),
        "original_name": state.cipher.decrypt_opt(get_opt(a, "original_name")).unwrap_or_default(),
        "created_at": iso_z(&get_s(a, "created_at")),
    })
}

async fn record_json(state: &SharedState, rec: &Rec, provider_name: Option<String>) -> ApiResult<Value> {
    let c = &state.cipher;
    let atts = sqlx::query(ATTACHMENT_SQL).bind(rec.s("id")).fetch_all(&state.pool).await?;
    let clinical: Value = rec
        .clinical
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(|s| serde_json::from_str(s).unwrap_or(Value::Null))
        .unwrap_or(Value::Null);
    let tags: Vec<String> = rec.opt("tags").unwrap_or_default().split(',').filter(|t| !t.is_empty()).map(String::from).collect();
    Ok(json!({
        "id": api_id(&rec.s("id")),
        "member_id": api_id(&rec.s("member_id")),
        "record_type": rec.s("record_type"),
        "record_date": rec.s("record_date"),
        "record_time": rec.opt("record_time").map(|t| model::iso_time(&t)),
        "clinical_data": clinical,
        "diagnosis": c.decrypt_opt(rec.opt("diagnosis")),
        "investigations": c.decrypt_opt(rec.opt("investigations")),
        "prescription_text": c.decrypt_opt(rec.opt("prescription_text")),
        "summary": c.decrypt_opt(rec.opt("summary")),
        "doctor_name": c.decrypt_opt(rec.opt("doctor_name")),
        "provider_id": rec.opt("provider_id").map(|p| api_id(&p)),
        "provider_name": provider_name,
        "tags": tags,
        "is_deleted": model::get_bool(&rec.row, "is_deleted"),
        "content_hash": rec.opt("content_hash"),
        "merged_into_id": rec.opt("merged_into_id").map(|p| api_id(&p)),
        "created_at": iso_z(&rec.s("created_at")),
        "attachments": atts.iter().map(|a| attachment_json(state, a)).collect::<Vec<_>>(),
    }))
}

/// Provider names for a page of records, household-scoped (one query).
async fn provider_names(state: &SharedState, user: &User, recs: &[Rec]) -> ApiResult<HashMap<String, String>> {
    let ids: Vec<String> = recs.iter().filter_map(|r| r.opt("provider_id")).collect::<HashSet<_>>().into_iter().collect();
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let hid = household_id(state, user).await?;
    let marks = vec!["?"; ids.len()].join(", ");
    let mut q = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT id, name FROM providers WHERE household_id = ? AND id IN ({marks})"
    )))
    .bind(hid);
    for id in ids {
        q = q.bind(id);
    }
    Ok(q.fetch_all(&state.pool).await?.iter().map(|r| (get_s(r, "id"), get_s(r, "name"))).collect())
}

async fn respond(state: &SharedState, user: &User, rec: &Rec) -> ApiResult<Value> {
    let names = provider_names(state, user, std::slice::from_ref(rec)).await?;
    let name = rec.opt("provider_id").and_then(|p| names.get(&p).cloned());
    record_json(state, rec, name).await
}

async fn load(state: &SharedState, id: &str) -> ApiResult<Option<Rec>> {
    let mut conn = state.pool.acquire().await?;
    Ok(model::fetch_by_id(&mut conn, "health_records", id).await?.map(|r| Rec::new(state, r)))
}

/// 404 unless the record exists, belongs to the member and (unless
/// `allow_deleted`) is live.
fn require_scoped(rec: Option<Rec>, member_id: &str, allow_deleted: bool) -> ApiResult<Rec> {
    match rec {
        Some(r) if r.s("member_id") == member_id && (allow_deleted || !model::get_bool(&r.row, "is_deleted")) => Ok(r),
        _ => Err(ApiError::not_found("Record not found")),
    }
}

async fn record_scoped(state: &SharedState, user: &User, member_id: &str, record_id: &str) -> ApiResult<(String, Rec)> {
    let member = scoped_member(state, user, member_id).await?;
    let mid = get_s(&member, "id");
    let rid = path_uuid("record_id", record_id)?;
    let rec = require_scoped(load(state, &rid).await?, &mid, false)?;
    Ok((mid, rec))
}

/// Used by the attachments router.
pub async fn record_scoped_row(state: &SharedState, user: &User, member_id: &str, record_id: &str) -> ApiResult<SqliteRow> {
    Ok(record_scoped(state, user, member_id, record_id).await?.1.row)
}

async fn validate_provider(state: &SharedState, user: &User, provider_id: Option<&str>) -> ApiResult<()> {
    if let Some(pid) = provider_id {
        crate::routes::providers::provider_in_household(state, user, pid).await?;
    }
    Ok(())
}

// ── handlers ──────────────────────────────────────────────────────────

async fn list_records(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let mut q = Query::new(raw);
    let record_type = q.opt("record_type", enumv(RECORD_TYPES));
    let limit = q.opt("limit", int(None, Some(200))).unwrap_or(50);
    let offset = q.opt("offset", int(Some(0), None)).unwrap_or(0);
    q.finish()?;
    let member = scoped_member(&state, &user, &member_id).await?;
    let rows = sqlx::query(
        "SELECT * FROM health_records WHERE member_id = ? AND is_deleted = 0 \
         AND (? IS NULL OR record_type = ?) \
         ORDER BY record_date DESC, created_at DESC LIMIT ? OFFSET ?",
    )
    .bind(get_s(&member, "id"))
    .bind(&record_type)
    .bind(&record_type)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.pool)
    .await?;
    let recs: Vec<Rec> = rows.into_iter().map(|r| Rec::new(&state, r)).collect();
    let names = provider_names(&state, &user, &recs).await?;
    let mut out = Vec::with_capacity(recs.len());
    for rec in &recs {
        let name = rec.opt("provider_id").and_then(|p| names.get(&p).cloned());
        out.push(record_json(&state, rec, name).await?);
    }
    Ok(Json(Value::Array(out)))
}

/// Text fields: (column, max length).
const TEXT_FIELDS: &[(&str, usize)] = &[
    ("diagnosis", 5000),
    ("investigations", 5000),
    ("prescription_text", 10000),
    ("summary", 10000),
    ("doctor_name", 200),
];

fn tag_list() -> impl Fn(&Value) -> crate::validate::Conv<Vec<String>> {
    list(None, Some(20), string(Str::ANY))
}

async fn create_record(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let member = scoped_member(&state, &user, &member_id).await?;
    let mid = get_s(&member, "id");
    let mut f = Fields::new(&body);
    let record_type = f.dflt("record_type", enumv(RECORD_TYPES)).unwrap_or_else(|| "other".into());
    let record_date = f.req("record_date", date);
    let record_time = f.opt("record_time", time);
    let clinical_in = f.opt("clinical_data", dict);
    let mut texts: HashMap<&str, Option<String>> = HashMap::new();
    for (col, max) in TEXT_FIELDS {
        texts.insert(col, f.opt_str(col, Str::max(*max)));
    }
    let mut provider_id = f.opt("provider_id", uuid);
    let tags = f.dflt("tags", tag_list()).unwrap_or_default();
    f.finish()?;
    let record_date = record_date.unwrap_or_default();
    validate_provider(&state, &user, provider_id.as_deref()).await?;

    let clinical = clinical_in.filter(|m| !m.is_empty()).map(|m| normalize_clinical_data(&m)).filter(|m| !m.is_empty());
    let content_hash =
        clinical.as_ref().map(|c| compute_content_hash(&record_type, &record_date, &Value::Object(c.clone())));
    let clinical_text = clinical.map(|c| pyjson::dumps(&Value::Object(c), DEFAULT));
    let id = crypto::uuid_hex();

    if record_type == "doctor_visit"
        && let Some(visit) = find_linked_visit(&state, &mid, &record_date, &id).await?
    {
        // Fill empty doctor/provider/diagnosis from the visit; never overwrite.
        let c = &state.cipher;
        let empty = |v: &Option<String>| v.as_deref().is_none_or(str::is_empty);
        if empty(&texts["doctor_name"]) && let Some(d) = c.decrypt_opt(visit.opt("doctor_name")).filter(|s| !s.is_empty()) {
            texts.insert("doctor_name", Some(d));
        }
        if provider_id.is_none() && let Some(p) = visit.opt("provider_id") {
            provider_id = Some(p);
        }
        if empty(&texts["diagnosis"]) && let Some(d) = c.decrypt_opt(visit.opt("diagnosis")).filter(|s| !s.is_empty()) {
            texts.insert("diagnosis", Some(d));
        }
    }

    let c = &state.cipher;
    let mut cols: Vec<(&str, Val)> = vec![
        ("id", id.clone().into()),
        ("member_id", mid.into()),
        ("record_type", record_type.into()),
        ("record_date", record_date.into()),
        ("record_time", record_time.map(time_db).into()),
        ("clinical_data", c.encrypt_opt(clinical_text.as_deref()).into()),
        ("provider_id", provider_id.into()),
        ("tags", tags.join(",").into()),
        ("content_hash", content_hash.into()),
        ("is_deleted", false.into()),
    ];
    for (col, _) in TEXT_FIELDS {
        cols.push((col, c.encrypt_opt(texts[col].as_deref()).into()));
    }
    let mut conn = state.pool.acquire().await?;
    model::insert(&mut conn, "health_records", cols).await?;
    drop(conn);
    let rec = load(&state, &id).await?.expect("just inserted");
    Ok((StatusCode::CREATED, Json(respond(&state, &user, &rec).await?)))
}

/// Nearest live doctor visit within ±7 days (excluding `exclude_id`).
async fn find_linked_visit(state: &SharedState, member_id: &str, record_date: &str, exclude_id: &str) -> ApiResult<Option<Rec>> {
    let Ok(d) = chrono::NaiveDate::parse_from_str(record_date, "%Y-%m-%d") else { return Ok(None) };
    let fmt = |d: chrono::NaiveDate| d.format("%Y-%m-%d").to_string();
    let rows = sqlx::query(
        "SELECT * FROM health_records WHERE member_id = ? AND record_type = 'doctor_visit' \
         AND is_deleted = 0 AND record_date BETWEEN ? AND ? AND id != ?",
    )
    .bind(member_id)
    .bind(fmt(d - chrono::Duration::days(VISIT_LINK_DAYS)))
    .bind(fmt(d + chrono::Duration::days(VISIT_LINK_DAYS)))
    .bind(exclude_id)
    .fetch_all(&state.pool)
    .await?;
    let dist = |r: &SqliteRow| {
        chrono::NaiveDate::parse_from_str(&get_s(r, "record_date"), "%Y-%m-%d").map(|x| (x - d).num_days().abs()).unwrap_or(i64::MAX)
    };
    // min() keeps the first of equal distances, like Python's min().
    let best = rows.into_iter().fold(None::<SqliteRow>, |best, r| match best {
        Some(b) if dist(&b) <= dist(&r) => Some(b),
        _ => Some(r),
    });
    Ok(best.map(|r| Rec::new(state, r)))
}

async fn get_record(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, record_id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let (_, rec) = record_scoped(&state, &user, &member_id, &record_id).await?;
    Ok(Json(respond(&state, &user, &rec).await?))
}

async fn update_record(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, record_id)): Path<(String, String)>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let (_, rec) = record_scoped(&state, &user, &member_id, &record_id).await?;
    let c = &state.cipher;
    let mut f = Fields::new(&body);
    let mut cols: Vec<(&str, Val)> = Vec::new();
    let mut record_type = rec.s("record_type");
    let mut record_date = rec.s("record_date");
    let mut clinical_text = rec.clinical.clone();
    let mut provider_check: Option<Option<String>> = None;

    // NOT NULL columns: null is a type error (Python would 500).
    if f.has("record_type")
        && let Some(v) = f.req("record_type", enumv(RECORD_TYPES)) {
            record_type = v.clone();
            cols.push(("record_type", v.into()));
        }
    if f.has("record_date")
        && let Some(v) = f.req("record_date", date) {
            record_date = v.clone();
            cols.push(("record_date", v.into()));
        }
    if f.has("record_time") {
        cols.push(("record_time", f.opt("record_time", time).map(time_db).into()));
    }
    if f.has("clinical_data") {
        let v = f.opt("clinical_data", dict).filter(|m| !m.is_empty());
        clinical_text = v.map(|m| pyjson::dumps(&Value::Object(normalize_clinical_data(&m)), DEFAULT));
        cols.push(("clinical_data", c.encrypt_opt(clinical_text.as_deref()).into()));
    }
    for (col, max) in TEXT_FIELDS {
        if f.has(col) {
            cols.push((col, c.encrypt_opt(f.opt_str(col, Str::max(*max)).as_deref()).into()));
        }
    }
    if f.has("provider_id") {
        let p = f.opt("provider_id", uuid);
        provider_check = Some(p.clone());
        cols.push(("provider_id", p.into()));
    }
    if f.has("tags") {
        cols.push(("tags", f.opt("tags", tag_list()).map(|t| t.join(",")).into()));
    }
    let hash_inputs_changed = ["clinical_data", "record_type", "record_date"].iter().any(|k| f.has(k));
    f.finish()?;
    if let Some(p) = provider_check {
        validate_provider(&state, &user, p.as_deref()).await?;
    }
    if hash_inputs_changed {
        let hash = clinical_text
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|s| compute_content_hash(&record_type, &record_date, &serde_json::from_str(s).unwrap_or(Value::Null)));
        cols.push(("content_hash", hash.into()));
    }
    let id = rec.s("id");
    let mut conn = state.pool.acquire().await?;
    model::update(&mut conn, "health_records", &id, cols).await?;
    drop(conn);
    let rec = load(&state, &id).await?.expect("exists");
    Ok(Json(respond(&state, &user, &rec).await?))
}

async fn delete_record(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, record_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let (_, rec) = record_scoped(&state, &user, &member_id, &record_id).await?;
    // Soft delete — keeps timeline history auditable.
    sqlx::query("UPDATE health_records SET is_deleted = 1 WHERE id = ?").bind(rec.s("id")).execute(&state.pool).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_many(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let member = scoped_member(&state, &user, &member_id).await?;
    let mut f = Fields::new(&body);
    let ids = f.req("record_ids", list(Some(1), Some(500), uuid)).unwrap_or_default();
    f.finish()?;
    let mut unique: Vec<String> = Vec::new();
    for id in ids {
        if !unique.contains(&id) {
            unique.push(id);
        }
    }
    let mut tx = state.pool.begin().await?;
    let mut found: HashSet<String> = HashSet::new();
    for id in &unique {
        let n = sqlx::query("UPDATE health_records SET is_deleted = 1 WHERE id = ? AND member_id = ? AND is_deleted = 0")
            .bind(id)
            .bind(get_s(&member, "id"))
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if n == 1 {
            found.insert(id.clone());
        }
    }
    tx.commit().await?;
    Ok(Json(json!({
        "deleted": found.len(),
        "not_found": unique.iter().filter(|id| !found.contains(*id)).map(|id| api_id(id)).collect::<Vec<_>>(),
    })))
}

async fn count_records(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let member = scoped_member(&state, &user, &member_id).await?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM health_records WHERE member_id = ? AND is_deleted = 0")
        .bind(get_s(&member, "id"))
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(json!({ "count": n })))
}

async fn check_filenames(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let member = scoped_member(&state, &user, &member_id).await?;
    let mut f = Fields::new(&body);
    let names = f.req("filenames", list(Some(1), Some(50), string(Str::ANY))).unwrap_or_default();
    f.finish()?;
    let wanted: HashSet<String> =
        names.iter().map(|n| n.trim().to_lowercase()).filter(|n| !n.is_empty()).collect();
    let rows = sqlx::query(
        "SELECT r.id, r.record_type, r.record_date, a.original_name FROM health_records r \
         JOIN attachments a ON a.record_id = r.id WHERE r.member_id = ? AND r.is_deleted = 0",
    )
    .bind(get_s(&member, "id"))
    .fetch_all(&state.pool)
    .await?;
    let matches: Vec<Value> = rows
        .iter()
        .filter_map(|r| {
            let name = state.cipher.decrypt_opt(get_opt(r, "original_name")).unwrap_or_default();
            wanted.contains(&name.trim().to_lowercase()).then(|| {
                json!({
                    "record_id": api_id(&get_s(r, "id")),
                    "record_type": get_s(r, "record_type"),
                    "record_date": get_s(r, "record_date"),
                    "filename": name,
                })
            })
        })
        .collect();
    Ok(Json(json!({ "matches": matches })))
}

// ── dedup ─────────────────────────────────────────────────────────────

/// Lowercased medication / lab names inside the clinical JSON.
fn structured_lists(clinical: Option<&str>) -> (HashSet<String>, HashSet<String>) {
    let parsed: Option<Value> = clinical.and_then(|s| serde_json::from_str(s).ok());
    let names = |key: &str| -> HashSet<String> {
        parsed
            .as_ref()
            .and_then(|p| p.get(key))
            .and_then(|v| v.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|m| m.as_object())
                    .filter_map(|m| m.get("name").filter(|n| truthy(n)).map(|n| py_str(n).trim().to_lowercase()))
                    .collect()
            })
            .unwrap_or_default()
    };
    (names("medications"), names("labs"))
}

fn jaccard(a: &HashSet<String>, b: &HashSet<String>) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    a.intersection(b).count() as f64 / a.union(b).count() as f64
}

/// Python truthiness of a JSON value.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

/// Python `str()` of a JSON scalar.
fn py_str(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Bool(b) => if *b { "True" } else { "False" }.into(),
        Value::Null => "None".into(),
        Value::Number(n) if n.is_f64() => pyjson::float_repr(n.as_f64().unwrap_or_default()),
        other => other.to_string(),
    }
}

/// `str(x.get(k) or "").lower()`
fn key_part(item: &Map<String, Value>, k: &str) -> String {
    item.get(k).filter(|v| truthy(v)).map(py_str).unwrap_or_default().to_lowercase()
}

/// Union medication/lab rows from the loser into the keeper; None when
/// nothing changed or either side isn't a JSON object.
fn union_clinical_data(keeper_raw: Option<&str>, loser_raw: Option<&str>) -> Option<String> {
    let mut keeper: Value = serde_json::from_str(keeper_raw.filter(|s| !s.is_empty())?).ok()?;
    let loser: Value = serde_json::from_str(loser_raw.filter(|s| !s.is_empty())?).ok()?;
    let (keeper_map, loser_map) = (keeper.as_object_mut()?, loser.as_object()?);
    let mut changed = false;
    for (list_key, fields) in [("medications", &["name", "dosage", "timing", "duration_days"][..]), ("labs", &["name", "result"][..])] {
        let Some(Value::Array(loser_items)) = loser_map.get(list_key) else { continue };
        if loser_items.is_empty() {
            continue;
        }
        let mut keeper_items = match keeper_map.get(list_key) {
            Some(Value::Array(a)) => a.clone(),
            _ => Vec::new(),
        };
        let key = |m: &Map<String, Value>| fields.iter().map(|k| key_part(m, k)).collect::<Vec<_>>();
        let mut seen: HashSet<Vec<String>> = keeper_items.iter().filter_map(|i| i.as_object()).map(key).collect();
        for item in loser_items {
            let Some(obj) = item.as_object() else { continue };
            if seen.insert(key(obj)) {
                keeper_items.push(item.clone());
                changed = true;
            }
        }
        keeper_map.insert(list_key.into(), Value::Array(keeper_items));
    }
    changed.then(|| pyjson::dumps(&keeper, DEFAULT))
}

struct DedupRec {
    rec: Rec,
    attachment_hashes: Vec<String>,
}

async fn load_active(state: &SharedState, member_id: &str) -> ApiResult<Vec<DedupRec>> {
    let rows = sqlx::query(
        "SELECT * FROM health_records WHERE member_id = ? AND is_deleted = 0 ORDER BY record_date DESC, created_at DESC",
    )
    .bind(member_id)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let hashes: Vec<String> = sqlx::query_scalar("SELECT content_hash FROM attachments WHERE record_id = ? ORDER BY rowid")
            .bind(get_s(&row, "id"))
            .fetch_all(&state.pool)
            .await?;
        out.push(DedupRec { rec: Rec::new(state, row), attachment_hashes: hashes });
    }
    Ok(out)
}

/// Keeper heuristic: more attachments, then richer payload, then older.
fn pick_primary<'a>(a: &'a DedupRec, b: &'a DedupRec) -> (&'a DedupRec, &'a DedupRec) {
    let key = |r: &DedupRec| {
        let created = crate::db::parse_db(&r.rec.s("created_at")).map(|d| -d.and_utc().timestamp_micros()).unwrap_or(0);
        (r.attachment_hashes.len(), r.rec.clinical.as_deref().unwrap_or("").chars().count(), created)
    };
    if key(a) >= key(b) { (a, b) } else { (b, a) }
}

async fn list_duplicates(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let member = scoped_member(&state, &user, &member_id).await?;
    let records = load_active(&state, &get_s(&member, "id")).await?;
    let ids: Vec<String> = records.iter().map(|r| r.rec.s("id")).collect();
    let canon = |i: usize| api_id(&ids[i]);

    // Insertion-ordered pairs: (i, j) with canonical id order → (reasons, score).
    let mut order: Vec<(usize, usize)> = Vec::new();
    let mut pairs: HashMap<(usize, usize), (Vec<&str>, i64)> = HashMap::new();
    let mut add = |a: usize, b: usize, reason: &'static str, score: i64| {
        let key = if canon(a) < canon(b) { (a, b) } else { (b, a) };
        let entry = pairs.entry(key).or_insert_with(|| {
            order.push(key);
            (Vec::new(), 0)
        });
        if !entry.0.contains(&reason) {
            entry.0.push(reason);
        }
        entry.1 = entry.1.max(score);
    };

    // 1. identical record content hash
    let mut by_hash: Vec<(String, Vec<usize>)> = Vec::new();
    for (i, r) in records.iter().enumerate() {
        if let Some(h) = r.rec.opt("content_hash").filter(|h| !h.is_empty()) {
            match by_hash.iter_mut().find(|(k, _)| *k == h) {
                Some((_, v)) => v.push(i),
                None => by_hash.push((h, vec![i])),
            }
        }
    }
    for (_, group) in &by_hash {
        for x in 0..group.len() {
            for y in x + 1..group.len() {
                add(group[x], group[y], "identical_content", 3);
            }
        }
    }
    // 2. shared attachment content hash
    let mut by_att: Vec<(String, Vec<usize>)> = Vec::new();
    for (i, r) in records.iter().enumerate() {
        for h in &r.attachment_hashes {
            match by_att.iter_mut().find(|(k, _)| k == h) {
                Some((_, v)) if !v.contains(&i) => v.push(i),
                Some(_) => {}
                None => by_att.push((h.clone(), vec![i])),
            }
        }
    }
    for (_, group) in &by_att {
        for x in 0..group.len() {
            for y in x + 1..group.len() {
                add(group[x], group[y], "same_attachment", 2);
            }
        }
    }
    // 3/4. heuristics over every pair
    let structured: Vec<_> = records.iter().map(|r| structured_lists(r.rec.clinical.as_deref())).collect();
    let day = |r: &DedupRec| chrono::NaiveDate::parse_from_str(&r.rec.s("record_date"), "%Y-%m-%d").ok();
    for i in 0..records.len() {
        for j in i + 1..records.len() {
            let (a, b) = (&records[i], &records[j]);
            if a.rec.s("record_type") == b.rec.s("record_type")
                && let (Some(da), Some(db)) = (day(a), day(b))
                && (da - db).num_days().abs() <= DATE_PROXIMITY_DAYS
            {
                add(i, j, "same_type_adjacent_date", 1);
            }
            if jaccard(&structured[i].0, &structured[j].0) >= CONTENT_SIMILARITY_THRESHOLD
                || jaccard(&structured[i].1, &structured[j].1) >= CONTENT_SIMILARITY_THRESHOLD
            {
                add(i, j, "similar_content", 1);
            }
        }
    }

    let mut results: Vec<(i64, String, Value)> = order
        .iter()
        .map(|key| {
            let (reasons, score) = &pairs[key];
            let (primary, duplicate) = pick_primary(&records[key.0], &records[key.1]);
            let mut sorted = reasons.clone();
            sorted.sort();
            let reason = sorted.join(",");
            let v = json!({
                "primary_id": api_id(&primary.rec.s("id")),
                "duplicate_id": api_id(&duplicate.rec.s("id")),
                "reason": reason,
                "score": score,
            });
            (*score, reason, v)
        })
        .collect();
    results.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    Ok(Json(json!({
        "pairs": results.into_iter().map(|r| r.2).collect::<Vec<_>>(),
        "total_records_scanned": records.len(),
    })))
}

async fn merge_record(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, record_id)): Path<(String, String)>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let member = scoped_member(&state, &user, &member_id).await?;
    let mid = get_s(&member, "id");
    let rid = path_uuid("record_id", &record_id)?;
    let mut f = Fields::new(&body);
    let primary_id = f.req("duplicate_of_id", uuid);
    f.finish()?;
    let primary_id = primary_id.unwrap_or_default();
    let duplicate = require_scoped(load(&state, &rid).await?, &mid, true)?;
    let primary = require_scoped(load(&state, &primary_id).await?, &mid, true)?;

    if rid == primary_id {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "A record cannot be merged into itself"));
    }
    if model::get_bool(&primary.row, "is_deleted") {
        return Err(ApiError::not_found("Primary record is already merged away"));
    }
    // Idempotent: re-merging into the same primary is a no-op.
    if duplicate.opt("merged_into_id").is_some() || model::get_bool(&duplicate.row, "is_deleted") {
        if duplicate.opt("merged_into_id").as_deref() == Some(primary_id.as_str()) {
            return Ok(Json(respond(&state, &user, &primary).await?));
        }
        return Err(ApiError::conflict("Record was already merged into another record"));
    }

    let c = &state.cipher;
    let mut tx = state.pool.begin().await?;
    sqlx::query("UPDATE attachments SET record_id = ? WHERE record_id = ?").bind(&primary_id).bind(&rid).execute(&mut *tx).await?;
    let mut cols: Vec<(&str, Val)> = Vec::new();
    // Fill-in missing fields from the duplicate (None only — "" counts as set).
    for col in ["diagnosis", "prescription_text", "summary", "doctor_name", "provider_id"] {
        if primary.opt(col).is_none() && duplicate.opt(col).is_some() {
            // Copy the stored value; encrypted columns re-encrypt under the primary key.
            let v = if col == "provider_id" {
                duplicate.opt(col)
            } else {
                c.encrypt_opt(c.decrypt_opt(duplicate.opt(col)).as_deref())
            };
            cols.push((col, v.into()));
        }
    }
    if let Some(dup_tags) = duplicate.opt("tags").filter(|t| !t.is_empty()) {
        let mut merged: Vec<String> = primary
            .opt("tags")
            .unwrap_or_default()
            .split(',')
            .chain(dup_tags.split(','))
            .filter(|t| !t.is_empty())
            .map(String::from)
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        if !merged.is_empty() {
            merged.sort();
            cols.push(("tags", merged.join(",").into()));
        }
    }
    if let Some(merged_cd) = union_clinical_data(primary.clinical.as_deref(), duplicate.clinical.as_deref()) {
        let hash = compute_content_hash(
            &primary.s("record_type"),
            &primary.s("record_date"),
            &serde_json::from_str(&merged_cd).unwrap_or(Value::Null),
        );
        cols.push(("clinical_data", c.encrypt_opt(Some(&merged_cd)).into()));
        cols.push(("content_hash", hash.into()));
    }
    model::update(&mut tx, "health_records", &primary_id, cols).await?;
    for table in ["lab_results", "medications", "vital_measurements"] {
        sqlx::query(sqlx::AssertSqlSafe(format!("UPDATE {table} SET record_id = ? WHERE record_id = ?")))
            .bind(&primary_id)
            .bind(&rid)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("UPDATE health_records SET merged_into_id = ?, is_deleted = 1 WHERE id = ?")
        .bind(&primary_id)
        .bind(&rid)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let primary = load(&state, &primary_id).await?.expect("exists");
    Ok(Json(respond(&state, &user, &primary).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_hash_matches_python() {
        // compute_content_hash("doctor_visit", date(2026, 1, 2),
        //   {"medications": [{"name": "Metformin", "dose": 500.0}], "consolidated_report": "x", "note": "é"})
        let clinical = json!({"medications": [{"name": "Metformin", "dose": 500.0}], "consolidated_report": "x", "note": "\u{e9}"});
        assert_eq!(
            compute_content_hash("doctor_visit", "2026-01-02", &clinical),
            "ece25a165295dc3d777aa4901ab8ff04bb05f893b884bb0213ab9d8e8979c286"
        );
    }

    #[test]
    fn normalizes_misfiled_advice() {
        let m = json!({"medications": ["drink water", {"name": "A"}], "labs": [], "advice": ["rest"]});
        let out = normalize_clinical_data(m.as_object().unwrap());
        assert_eq!(Value::Object(out), json!({"medications": [{"name": "A"}], "advice": ["rest", "drink water"]}));
    }

    #[test]
    fn union_dedupes_rows() {
        let keeper = r#"{"medications": [{"name": "A", "dosage": "5"}]}"#;
        let loser = r#"{"medications": [{"name": "a", "dosage": "5"}, {"name": "B"}], "labs": [{"name": "Hb", "result": 12.0}]}"#;
        let merged = union_clinical_data(Some(keeper), Some(loser)).unwrap();
        assert_eq!(
            merged,
            r#"{"medications": [{"name": "A", "dosage": "5"}, {"name": "B"}], "labs": [{"name": "Hb", "result": 12.0}]}"#
        );
        assert!(union_clinical_data(Some(keeper), Some(keeper)).is_none());
    }
}
