//! Device sync (docs/SYNC.md) — port of `backend/app/services/sync_service.py`
//! and `backend/app/routers/sync_host.py`, so a phone (this crate) and a
//! desktop (Python) pair and merge with each other.
//!
//! Change tracking is in SQL (`sync_updated_at` + triggers from the
//! `a0c1d2e3f4a5` migration). Encrypted columns travel decrypted inside a
//! Fernet envelope under the pair's sync key and are re-encrypted with this
//! device's key on arrival.

use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use std::sync::LazyLock;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path as UrlPath, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use base64::Engine;
use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use regex::Regex;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::sqlite::SqliteRow;
use sqlx::{Column, Row, SqliteConnection, TypeInfo, ValueRef};

use crate::SharedState;
use crate::crypto::{Cipher, hex, uuid_hex};
use crate::db::{ENCRYPTED_COLUMNS, api_id, iso_z, now_db};
use crate::error::ApiError;
use crate::model::{Val, exec};

pub const SYNCED_TABLES: [&str; 12] = [
    "family_members",
    "providers",
    "provider_assignments",
    "health_records",
    "attachments",
    "lab_results",
    "vital_measurements",
    "medications",
    "allergies",
    "condition_episodes",
    "appointments",
    "reminders",
];
pub const FORMAT: i64 = 1;
pub const CODE_PREFIX: &str = "hmsync1:";
const NOW_SQL: &str = "SELECT strftime('%Y-%m-%d %H:%M:%f', 'now')";
const MEMBERS: &str = "SELECT id FROM family_members WHERE household_id = ?";
const HOUSEHOLD_TABLES: [&str; 2] = ["family_members", "providers"];
const TOKEN: &str = "application/octet-stream";

static FILE_PATH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^files/[0-9a-f]{2}/([0-9a-f]{64})\.[a-z0-9]+$").unwrap());
static DEVICE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9a-f]{32}$").unwrap());
static HASH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9a-f]{64}$").unwrap());
static CODE_URL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^https?://[^\s/]+(:\d+)?$").unwrap());

/// A sync failure: `User` is shown to the person (400/502), `Api` is an
/// ordinary server error.
#[derive(Debug)]
pub enum SyncFail {
    User(String),
    Api(ApiError),
}

impl From<sqlx::Error> for SyncFail {
    fn from(e: sqlx::Error) -> Self {
        SyncFail::Api(e.into())
    }
}
impl From<ApiError> for SyncFail {
    fn from(e: ApiError) -> Self {
        SyncFail::Api(e)
    }
}

impl SyncFail {
    pub fn into_api(self, status: StatusCode) -> ApiError {
        match self {
            SyncFail::User(m) => ApiError::new(status, m),
            SyncFail::Api(e) => e,
        }
    }
}

fn user(msg: &str) -> SyncFail {
    SyncFail::User(msg.to_string())
}

pub type SyncResult<T> = Result<T, SyncFail>;

fn encrypted(table: &str) -> &'static [&'static str] {
    ENCRYPTED_COLUMNS
        .iter()
        .find(|(t, _)| *t == table)
        .map(|(_, cols)| *cols)
        .unwrap_or(&[])
}

fn scope(table: &str) -> String {
    match table {
        "family_members" | "providers" => "household_id = ?".into(),
        "attachments" => {
            format!("record_id IN (SELECT id FROM health_records WHERE member_id IN ({MEMBERS}))")
        }
        _ => format!("member_id IN ({MEMBERS})"),
    }
}

/// `sent_ack` minus the 5 s overlap, in the trigger timestamp format.
pub fn minus_margin(ts: &str) -> String {
    match chrono::NaiveDateTime::parse_from_str(ts, "%Y-%m-%d %H:%M:%S%.f") {
        Ok(dt) => (dt - chrono::Duration::seconds(5)).format("%Y-%m-%d %H:%M:%S%.3f").to_string(),
        Err(_) => ts.to_string(),
    }
}

fn later(a: Option<String>, b: Option<&str>) -> Option<String> {
    match (a, b) {
        (None, b) => b.map(String::from),
        (a, None) => a,
        (Some(a), Some(b)) => Some(if b > a.as_str() { b.to_string() } else { a }),
    }
}

// ── device identity ────────────────────────────────────────────────────

pub async fn meta(conn: &mut SqliteConnection, key: &str) -> SyncResult<Option<String>> {
    Ok(sqlx::query_scalar("SELECT value FROM sync_meta WHERE key = ?")
        .bind(key)
        .fetch_optional(conn)
        .await?
        .flatten())
}

pub async fn set_meta(conn: &mut SqliteConnection, key: &str, value: &str) -> SyncResult<()> {
    sqlx::query(
        "INSERT INTO sync_meta (key, value) VALUES (?, ?) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn device_id(conn: &mut SqliteConnection) -> SyncResult<String> {
    if let Some(id) = meta(conn, "device_id").await?.filter(|v| !v.is_empty()) {
        return Ok(id);
    }
    let id = uuid_hex();
    set_meta(conn, "device_id", &id).await?;
    Ok(id)
}

pub async fn device_name(conn: &mut SqliteConnection) -> SyncResult<String> {
    Ok(meta(conn, "device_name")
        .await?
        .filter(|v| !v.is_empty())
        .unwrap_or_else(default_device_name))
}

/// The host name where there is one; Android reports "localhost".
pub fn default_device_name() -> String {
    let host = std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap_or_default();
    let host = host.trim();
    if host.is_empty() || host == "localhost" {
        if cfg!(target_os = "android") { "Android phone" } else { "Health Manager" }.to_string()
    } else {
        host.chars().take(100).collect()
    }
}

pub async fn lan_enabled(conn: &mut SqliteConnection) -> SyncResult<bool> {
    Ok(meta(conn, "lan_enabled").await?.as_deref() == Some("1"))
}

/// This machine's non-loopback IPv4 address (the route to the LAN).
pub fn lan_addresses() -> Vec<String> {
    let probe = std::net::UdpSocket::bind("0.0.0.0:0").and_then(|s| {
        s.connect("192.0.2.1:9")?; // UDP connect sends nothing
        s.local_addr()
    });
    match probe {
        Ok(addr) if !addr.ip().is_loopback() && !addr.ip().is_unspecified() => {
            vec![addr.ip().to_string()]
        }
        _ => Vec::new(),
    }
}

pub fn listener_urls(state: &SharedState) -> Vec<String> {
    if !state.cfg.sync_advertise_urls.is_empty() {
        return state.cfg.sync_advertise_urls.clone();
    }
    lan_addresses()
        .into_iter()
        .map(|ip| format!("http://{ip}:{}", state.cfg.sync_port))
        .collect()
}

// ── pairing codes ──────────────────────────────────────────────────────

pub struct Code {
    pub device_id: String,
    pub name: String,
    pub key: String,
    pub urls: Vec<String>,
}

pub fn make_code(device: &str, name: &str, key: &str, urls: &[String]) -> String {
    let payload = json!({"device_id": device, "name": name, "key": key, "urls": urls});
    format!("{CODE_PREFIX}{}", URL_SAFE_NO_PAD.encode(payload.to_string()))
}

pub fn parse_code(code: &str) -> SyncResult<Code> {
    let code: String = code.split_whitespace().collect();
    let Some(raw) = code.strip_prefix(CODE_PREFIX) else {
        return Err(user("Not a Health Manager pairing code"));
    };
    let damaged = || user("The pairing code is damaged — copy or scan it again");
    let bytes = URL_SAFE_NO_PAD.decode(raw.trim_end_matches('=')).map_err(|_| damaged())?;
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| damaged())?;
    let key = data.get("key").and_then(Value::as_str).ok_or_else(damaged)?;
    fernet::Fernet::new(key).ok_or_else(damaged)?;
    let device = data.get("device_id").and_then(Value::as_str).filter(|d| DEVICE.is_match(d));
    let device = device.ok_or_else(damaged)?;
    let urls = match data.get("urls") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => {
            let mut out = Vec::new();
            for u in items {
                out.push(u.as_str().ok_or_else(damaged)?.to_string());
            }
            out
        }
        Some(_) => return Err(damaged()),
    };
    let name = data
        .get("name")
        .and_then(Value::as_str)
        .filter(|n| !n.is_empty())
        .unwrap_or("Device");
    Ok(Code {
        device_id: device.to_string(),
        name: name.chars().take(100).collect(),
        key: key.to_string(),
        urls: urls.into_iter().filter(|u| CODE_URL.is_match(u)).take(8).collect(),
    })
}

pub fn new_sync_key() -> String {
    fernet::Fernet::generate_key()
}

// ── peers ──────────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct Peer {
    pub id: String,
    pub device_id: Option<String>,
    pub name: String,
    pub key: String,
    pub urls: Vec<String>,
    pub household_id: String,
    pub recv_mark: Option<String>,
    pub sent_ack: Option<String>,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    pub created_at: String,
}

impl Peer {
    pub fn new(household_id: &str, device_id: Option<String>, name: &str, key: &str) -> Self {
        Peer {
            id: uuid_hex(),
            device_id,
            name: name.to_string(),
            key: key.to_string(),
            urls: Vec::new(),
            household_id: household_id.to_string(),
            recv_mark: None,
            sent_ack: None,
            last_sync_at: None,
            last_error: None,
            created_at: now_db(),
        }
    }

    fn from_row(row: &SqliteRow, cipher: &Cipher) -> Self {
        let urls: Option<String> = row.get("urls");
        Peer {
            id: row.get("id"),
            device_id: row.get("device_id"),
            name: row.get("name"),
            key: cipher.decrypt_opt(row.get("sync_key")).unwrap_or_default(),
            urls: urls
                .and_then(|u| serde_json::from_str::<Vec<Value>>(&u).ok())
                .unwrap_or_default()
                .into_iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect(),
            household_id: row.get("household_id"),
            recv_mark: row.get("recv_mark"),
            sent_ack: row.get("sent_ack"),
            last_sync_at: row.get("last_sync_at"),
            last_error: row.get("last_error"),
            created_at: row.get("created_at"),
        }
    }

    pub fn fernet(&self) -> SyncResult<fernet::Fernet> {
        fernet::Fernet::new(&self.key).ok_or_else(|| user("This pairing's key is damaged — pair again"))
    }

    pub fn json(&self) -> Value {
        json!({
            "id": api_id(&self.id),
            "device_id": self.device_id,
            "name": self.name,
            "paired": self.device_id.is_some(),
            "urls": self.urls,
            "last_sync_at": self.last_sync_at.as_deref().map(iso_z),
            "last_error": self.last_error,
            "created_at": iso_z(&self.created_at),
        })
    }

    fn urls_json(&self) -> String {
        serde_json::to_string(&self.urls).unwrap_or_else(|_| "[]".into())
    }

    pub fn complete_pairing(&mut self, device: &str, name: Option<&str>, urls: Option<Vec<String>>) {
        if self.device_id.is_none() {
            self.device_id = Some(device.to_string());
        }
        if let Some(n) = name.filter(|n| !n.is_empty()) {
            self.name = n.chars().take(100).collect();
        }
        if let Some(u) = urls.filter(|u| !u.is_empty()) {
            self.urls = u;
        }
    }

    /// Insert or update every column.
    pub async fn save(&self, conn: &mut SqliteConnection, cipher: &Cipher) -> SyncResult<()> {
        sqlx::query(
            "INSERT INTO sync_peers (id, device_id, name, sync_key, urls, household_id, recv_mark, \
             sent_ack, last_sync_at, last_error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
             ON CONFLICT(id) DO UPDATE SET device_id = excluded.device_id, name = excluded.name, \
             sync_key = excluded.sync_key, urls = excluded.urls, recv_mark = excluded.recv_mark, \
             sent_ack = excluded.sent_ack, last_sync_at = excluded.last_sync_at, \
             last_error = excluded.last_error",
        )
        .bind(&self.id)
        .bind(&self.device_id)
        .bind(&self.name)
        .bind(cipher.encrypt_opt(Some(&self.key)))
        .bind(self.urls_json())
        .bind(&self.household_id)
        .bind(&self.recv_mark)
        .bind(&self.sent_ack)
        .bind(&self.last_sync_at)
        .bind(&self.last_error)
        .bind(&self.created_at)
        .execute(conn)
        .await?;
        Ok(())
    }
}

pub async fn peers(conn: &mut SqliteConnection, cipher: &Cipher) -> SyncResult<Vec<Peer>> {
    let rows = sqlx::query("SELECT * FROM sync_peers ORDER BY created_at, name")
        .fetch_all(conn)
        .await?;
    Ok(rows.iter().map(|r| Peer::from_row(r, cipher)).collect())
}

pub async fn peer_by_id(conn: &mut SqliteConnection, cipher: &Cipher, id: &str) -> SyncResult<Option<Peer>> {
    let row = sqlx::query("SELECT * FROM sync_peers WHERE id = ?")
        .bind(id)
        .fetch_optional(conn)
        .await?;
    Ok(row.map(|r| Peer::from_row(&r, cipher)))
}

pub async fn peer_by_device(conn: &mut SqliteConnection, cipher: &Cipher, device: &str) -> SyncResult<Option<Peer>> {
    let row = sqlx::query("SELECT * FROM sync_peers WHERE device_id = ? LIMIT 1")
        .bind(device)
        .fetch_optional(conn)
        .await?;
    Ok(row.map(|r| Peer::from_row(&r, cipher)))
}

fn open_with(peer: &Peer, token: &[u8]) -> Option<Vec<u8>> {
    let f = fernet::Fernet::new(&peer.key)?;
    f.decrypt(std::str::from_utf8(token).ok()?.trim()).ok()
}

/// The peer whose key opens `token`: by device id, else any pending one.
pub async fn identify(
    conn: &mut SqliteConnection,
    cipher: &Cipher,
    token: &[u8],
    device: Option<&str>,
) -> SyncResult<(Peer, Vec<u8>)> {
    if let Some(d) = device
        && let Some(peer) = peer_by_device(conn, cipher, d).await?
        && let Some(plain) = open_with(&peer, token)
    {
        return Ok((peer, plain));
    }
    for peer in peers(conn, cipher).await? {
        if (peer.device_id.is_none() || device.is_none())
            && let Some(plain) = open_with(&peer, token)
        {
            return Ok((peer, plain));
        }
    }
    Err(user("This sync data is not from a paired device"))
}

// ── changesets ─────────────────────────────────────────────────────────

fn row_json(row: &SqliteRow) -> Map<String, Value> {
    let mut m = Map::new();
    for (i, col) in row.columns().iter().enumerate() {
        let v = match row.try_get_raw(i) {
            Ok(raw) if !raw.is_null() => match raw.type_info().name() {
                "INTEGER" => json!(row.get::<i64, _>(i)),
                "REAL" => json!(row.get::<f64, _>(i)),
                "TEXT" => json!(row.get::<String, _>(i)),
                _ => Value::Null,
            },
            _ => Value::Null,
        };
        m.insert(col.name().to_string(), v);
    }
    m
}

pub type Ids = HashMap<String, HashSet<String>>;

/// This device's changes for `peer` since its last acknowledgement.
pub async fn export_changes(
    conn: &mut SqliteConnection,
    cipher: &Cipher,
    peer: &Peer,
    exclude: &Ids,
) -> SyncResult<Value> {
    let generated_at: String = sqlx::query_scalar(NOW_SQL).fetch_one(&mut *conn).await?;
    let since = peer.sent_ack.as_deref().map(minus_margin);
    let mut rows = Map::new();
    for table in SYNCED_TABLES {
        let mut sql = format!("SELECT * FROM {table} WHERE {}", scope(table));
        if since.is_some() {
            sql += " AND sync_updated_at > ?";
        }
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(&peer.household_id);
        if let Some(s) = &since {
            q = q.bind(s.clone());
        }
        let found = q.fetch_all(&mut *conn).await?;
        let skip = exclude.get(table);
        let mut out = Vec::new();
        for row in &found {
            let mut item = row_json(row);
            let id = item.get("id").and_then(Value::as_str).unwrap_or_default();
            if skip.is_some_and(|s| s.contains(id)) {
                continue;
            }
            for col in encrypted(table) {
                if let Some(Value::String(s)) = item.get(*col)
                    && !s.is_empty()
                {
                    let plain = cipher.decrypt_opt(Some(s.clone()));
                    item.insert((*col).to_string(), json!(plain));
                }
            }
            out.push(Value::Object(item));
        }
        if !out.is_empty() {
            rows.insert(table.to_string(), Value::Array(out));
        }
    }
    let mut tsql = String::from("SELECT table_name, row_id, deleted_at FROM sync_tombstones");
    if since.is_some() {
        tsql += " WHERE deleted_at > ?";
    }
    let mut q = sqlx::query(sqlx::AssertSqlSafe(tsql));
    if let Some(s) = &since {
        q = q.bind(s.clone());
    }
    let tombstones: Vec<Value> = q
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .filter(|r| SYNCED_TABLES.contains(&r.get::<String, _>(0).as_str()))
        .map(|r| json!({"table": r.get::<String, _>(0), "row_id": r.get::<String, _>(1), "deleted_at": r.get::<String, _>(2)}))
        .collect();
    Ok(json!({
        "format": FORMAT,
        "from_device": device_id(conn).await?,
        "from_name": device_name(conn).await?,
        "generated_at": generated_at,
        "ack": peer.recv_mark,
        "rows": rows,
        "tombstones": tombstones,
    }))
}

pub fn changeset_size(cs: &Value) -> (usize, usize) {
    let rows = cs
        .get("rows")
        .and_then(Value::as_object)
        .map(|m| m.values().filter_map(Value::as_array).map(Vec::len).sum())
        .unwrap_or(0);
    let tombs = cs.get("tombstones").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    (rows, tombs)
}

#[derive(Default, Debug)]
pub struct Applied {
    pub rows: usize,
    pub tombstones: usize,
    pub skipped: usize,
    pub blobs: usize,
    pub ids: Ids,
    pub gc_files: Vec<(String, String)>,
}

fn to_val(v: &Value) -> Val {
    match v {
        Value::Null => Val::Null,
        Value::Bool(b) => Val::Int(*b as i64),
        Value::Number(n) => n.as_i64().map(Val::Int).unwrap_or_else(|| Val::Float(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => Val::Text(s.clone()),
        other => Val::Text(other.to_string()),
    }
}

/// Merge a peer's changeset (last writer wins) and advance the peer's
/// marks (the caller saves the peer). Does not commit.
pub async fn apply_changes(
    conn: &mut SqliteConnection,
    cipher: &Cipher,
    peer: &mut Peer,
    cs: &Value,
) -> SyncResult<Applied> {
    if cs.get("format").and_then(Value::as_f64) != Some(FORMAT as f64) {
        return Err(user("Unsupported sync data — update the app on both devices"));
    }
    if let Some(dev) = &peer.device_id
        && cs.get("from_device").and_then(Value::as_str) != Some(dev.as_str())
    {
        return Err(user("Sync data came from a different device"));
    }
    let mut out = Applied::default();
    let empty = Map::new();
    let rows = cs.get("rows").and_then(Value::as_object).unwrap_or(&empty);
    for table in SYNCED_TABLES {
        let Some(incoming) = rows.get(table).and_then(Value::as_array) else {
            continue;
        };
        if incoming.is_empty() {
            continue;
        }
        let local_cols: HashSet<String> =
            sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA table_info({table})")))
                .fetch_all(&mut *conn)
                .await?
                .iter()
                .map(|r| r.get::<String, _>(1))
                .collect();
        for row in incoming {
            let Some(obj) = row.as_object() else {
                out.skipped += 1;
                continue;
            };
            let (Some(rid), Some(ts)) = (
                obj.get("id").and_then(Value::as_str),
                obj.get("sync_updated_at").and_then(Value::as_str),
            ) else {
                out.skipped += 1;
                continue;
            };
            let local: Option<Option<String>> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "SELECT sync_updated_at FROM {table} WHERE id = ?"
            )))
            .bind(rid)
            .fetch_optional(&mut *conn)
            .await?;
            if let Some(Some(l)) = &local
                && l.as_str() >= ts
            {
                out.skipped += 1;
                continue;
            }
            let tomb: Option<String> = sqlx::query_scalar(
                "SELECT deleted_at FROM sync_tombstones WHERE table_name = ? AND row_id = ?",
            )
            .bind(table)
            .bind(rid)
            .fetch_optional(&mut *conn)
            .await?;
            if tomb.as_deref().is_some_and(|t| t >= ts) {
                out.skipped += 1;
                continue;
            }
            let mut values: Vec<(String, Val)> = obj
                .iter()
                .filter(|(c, _)| local_cols.contains(c.as_str()))
                .map(|(c, v)| (c.clone(), to_val(v)))
                .collect();
            if HOUSEHOLD_TABLES.contains(&table) {
                let hh = Val::Text(peer.household_id.clone());
                match values.iter_mut().find(|(c, _)| c == "household_id") {
                    Some(slot) => slot.1 = hh,
                    None => values.push(("household_id".into(), hh)),
                }
            }
            for (col, val) in values.iter_mut() {
                if encrypted(table).contains(&col.as_str())
                    && let Val::Text(s) = val
                    && !s.is_empty()
                {
                    *val = Val::Text(cipher.encrypt_opt(Some(s)).unwrap_or_default());
                }
            }
            let names: Vec<&str> = values.iter().map(|(c, _)| c.as_str()).collect();
            let sets: Vec<String> = names
                .iter()
                .filter(|c| **c != "id")
                .map(|c| format!("{c} = excluded.{c}"))
                .collect();
            let sql = format!(
                "INSERT OR IGNORE INTO {table} ({}) VALUES ({}) ON CONFLICT(id) DO UPDATE SET {}",
                names.join(", "),
                vec!["?"; names.len()].join(", "),
                sets.join(", ")
            );
            let changed = exec(&mut *conn, sql, values.into_iter().map(|(_, v)| v).collect()).await?;
            if changed == 0 {
                out.skipped += 1; // another unique key already holds it
                continue;
            }
            if tomb.is_some() {
                sqlx::query("DELETE FROM sync_tombstones WHERE table_name = ? AND row_id = ?")
                    .bind(table)
                    .bind(rid)
                    .execute(&mut *conn)
                    .await?;
            }
            out.rows += 1;
            out.ids.entry(table.to_string()).or_default().insert(rid.to_string());
        }
    }
    for tb in cs.get("tombstones").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
        let field = |k: &str| tb.get(k).and_then(Value::as_str);
        let (Some(table), Some(rid), Some(at)) = (field("table"), field("row_id"), field("deleted_at")) else {
            out.skipped += 1;
            continue;
        };
        if !SYNCED_TABLES.contains(&table) {
            out.skipped += 1;
            continue;
        }
        let extra = if table == "attachments" { ", content_hash, file_path" } else { "" };
        let local = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT sync_updated_at{extra} FROM {table} WHERE id = ?"
        )))
        .bind(rid)
        .fetch_optional(&mut *conn)
        .await?;
        if let Some(l) = &local
            && l.get::<Option<String>, _>(0).is_some_and(|ts| ts.as_str() > at)
        {
            out.skipped += 1;
            continue;
        }
        let set_clause = if let Some(l) = &local {
            if table == "attachments" {
                out.gc_files.push((l.get(1), l.get(2)));
            }
            sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {table} WHERE id = ?")))
                .bind(rid)
                .execute(&mut *conn)
                .await?;
            out.tombstones += 1;
            "deleted_at = excluded.deleted_at"
        } else {
            "deleted_at = max(deleted_at, excluded.deleted_at)"
        };
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO sync_tombstones (table_name, row_id, deleted_at) VALUES (?, ?, ?) \
             ON CONFLICT(table_name, row_id) DO UPDATE SET {set_clause}"
        )))
        .bind(table)
        .bind(rid)
        .bind(at)
        .execute(&mut *conn)
        .await?;
    }
    peer.recv_mark = later(peer.recv_mark.take(), cs.get("generated_at").and_then(Value::as_str));
    peer.sent_ack = later(peer.sent_ack.take(), cs.get("ack").and_then(Value::as_str));
    Ok(out)
}

// ── attachment files ───────────────────────────────────────────────────

/// content_hash → file_path for the paired household's attachments.
pub async fn blob_paths(
    conn: &mut SqliteConnection,
    peer: &Peer,
    only: Option<&HashSet<String>>,
) -> SyncResult<HashMap<String, String>> {
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT DISTINCT content_hash, file_path FROM attachments WHERE {}",
        scope("attachments")
    )))
    .bind(&peer.household_id)
    .fetch_all(conn)
    .await?;
    let mut out = HashMap::new();
    for r in rows {
        let (h, path): (Option<String>, Option<String>) = (r.get(0), r.get(1));
        let (Some(h), Some(path)) = (h, path) else { continue };
        let ok = FILE_PATH.captures(&path).is_some_and(|c| c[1] == h);
        if ok && only.is_none_or(|o| o.contains(&h)) {
            out.insert(h, path);
        }
    }
    Ok(out)
}

pub async fn missing_blobs(state: &SharedState, conn: &mut SqliteConnection, peer: &Peer) -> SyncResult<Vec<String>> {
    let root = &state.cfg.storage_path;
    let mut out: Vec<String> = blob_paths(conn, peer, None)
        .await?
        .into_iter()
        .filter(|(_, p)| !root.join(p).is_file())
        .map(|(h, _)| h)
        .collect();
    out.sort();
    Ok(out)
}

pub fn read_blob(state: &SharedState, rel: &str) -> Option<Vec<u8>> {
    let data = std::fs::read(state.cfg.storage_path.join(rel)).ok()?;
    state.cipher.decrypt_bytes(&data)
}

/// Store a received file (re-encrypted with this device's key).
pub fn write_blob(state: &SharedState, rel: &str, content_hash: &str, data: &[u8]) -> bool {
    if hex(&Sha256::digest(data)) != content_hash {
        return false;
    }
    let dest = state.cfg.storage_path.join(rel);
    if dest.exists() {
        return true;
    }
    let write = || -> std::io::Result<()> {
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let tmp = dest.with_extension("tmp");
        std::fs::write(&tmp, state.cipher.encrypt_bytes(data))?;
        std::fs::rename(&tmp, &dest)
    };
    match write() {
        Ok(()) => true,
        Err(e) => {
            tracing::warn!("sync: could not store {rel}: {e}");
            false
        }
    }
}

fn summary(sent: (usize, usize, usize), got: &Applied) -> Value {
    json!({
        "sent": {"rows": sent.0, "tombstones": sent.1, "blobs": sent.2},
        "received": {"rows": got.rows, "tombstones": got.tombstones, "blobs": got.blobs},
        "skipped": got.skipped,
        "at": iso_z(&now_db()),
    })
}

// ── network client ─────────────────────────────────────────────────────

fn client(timeout: Duration, connect: Duration) -> reqwest::Client {
    crate::tls::install();
    reqwest::Client::builder()
        .timeout(timeout)
        .connect_timeout(connect)
        .build()
        .expect("http client")
}

/// Tell a paired device who we are (completes its pending pairing).
pub async fn hello(state: &SharedState, peer: &mut Peer) -> SyncResult<bool> {
    let mut conn = state.pool.acquire().await?;
    let me = device_id(&mut conn).await?;
    let name = device_name(&mut conn).await?;
    drop(conn);
    let mine = if listening(state).await { listener_urls(state) } else { Vec::new() };
    let body = peer.fernet()?.encrypt(json!({"name": name, "urls": mine}).to_string().as_bytes());
    let http = client(Duration::from_secs(10), Duration::from_secs(3));
    for base in peer.urls.clone() {
        let Ok(resp) = http
            .post(format!("{base}/sync/v1/hello"))
            .header("x-sync-device", &me)
            .header(header::CONTENT_TYPE, TOKEN)
            .body(body.clone())
            .send()
            .await
        else {
            continue;
        };
        if resp.status() != reqwest::StatusCode::OK {
            continue;
        }
        let Ok(bytes) = resp.bytes().await else { continue };
        if let Some(plain) = open_with(peer, &bytes) {
            if let Some(n) = serde_json::from_slice::<Value>(&plain)
                .ok()
                .and_then(|v| v.get("name").and_then(Value::as_str).map(String::from))
                .filter(|n| !n.is_empty())
            {
                peer.name = n.chars().take(100).collect();
            }
            return Ok(true);
        }
    }
    Ok(false)
}

async fn remote_error(resp: reqwest::Response) -> String {
    let status = resp.status().as_u16();
    let detail = resp
        .bytes()
        .await
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v.get("detail").and_then(Value::as_str).map(String::from));
    format!("The other device refused the sync: {}", detail.unwrap_or_else(|| status.to_string()))
}

/// One exchange with the peer's listener plus file transfers. Returns the
/// summary; the caller records failures on the peer.
pub async fn network_sync(state: &SharedState, mut peer: Peer) -> SyncResult<Value> {
    if peer.device_id.is_none() {
        return Err(user(
            "Pairing with this device isn't finished yet — import a sync file from it first",
        ));
    }
    let fernet = peer.fernet()?;
    let mut conn = state.pool.acquire().await?;
    let me = device_id(&mut conn).await?;
    let cs = export_changes(&mut conn, &state.cipher, &peer, &Ids::new()).await?;
    drop(conn);
    let (sent_rows, sent_tombs) = changeset_size(&cs);
    let body = fernet.encrypt(cs.to_string().as_bytes());
    let http = client(Duration::from_secs(300), Duration::from_secs(5));
    let mut answer = None;
    let mut tried: Vec<String> = Vec::new();
    for attempt in 0..2 {
        let urls: Vec<String> = if attempt == 0 {
            peer.urls.clone()
        } else {
            // Addresses change (DHCP): look the device up on the network.
            crate::sync_discovery::search(state, Some(&me))
                .await
                .into_iter()
                .filter(|d| d["device_id"].as_str() == peer.device_id.as_deref())
                .filter_map(|d| d["url"].as_str().map(String::from))
                .filter(|u| !tried.contains(u))
                .collect()
        };
        for base in urls {
            tried.push(base.clone());
            match http
                .post(format!("{base}/sync/v1/exchange"))
                .header("x-sync-device", &me)
                .header(header::CONTENT_TYPE, TOKEN)
                .body(body.clone())
                .send()
                .await
            {
                Err(_) => continue,
                Ok(resp) if resp.status() != reqwest::StatusCode::OK => {
                    return Err(SyncFail::User(remote_error(resp).await));
                }
                Ok(resp) => {
                    answer = Some((base, resp));
                    break;
                }
            }
        }
        if answer.is_some() {
            break;
        }
    }
    let Some((base, resp)) = answer else {
        return Err(SyncFail::User(format!(
            "{} isn't reachable. Open the app on it, on the same Wi-Fi, and try again.",
            peer.name
        )));
    };
    let unreadable = || user("The other device answered with data this pairing cannot read");
    let bytes = resp.bytes().await.map_err(|_| unreadable())?;
    let reply: Value = open_with(&peer, &bytes)
        .and_then(|p| serde_json::from_slice(&p).ok())
        .ok_or_else(unreadable)?;
    let mut tx = state.pool.begin().await?;
    let mut got = apply_changes(&mut tx, &state.cipher, &mut peer, reply.get("changeset").unwrap_or(&Value::Null)).await?;
    peer.save(&mut tx, &state.cipher).await?;
    tx.commit().await?;
    crate::routes::members::gc_unreferenced_files(state, std::mem::take(&mut got.gc_files)).await?;

    let mut conn = state.pool.acquire().await?;
    let need: HashSet<String> = reply
        .get("need_blobs")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let mut sent_blobs = 0;
    for (h, rel) in blob_paths(&mut conn, &peer, Some(&need)).await? {
        let Some(data) = read_blob(state, &rel) else { continue };
        let r = http
            .put(format!("{base}/sync/v1/blob/{h}"))
            .header("x-sync-device", &me)
            .header(header::CONTENT_TYPE, TOKEN)
            .body(fernet.encrypt(&data))
            .send()
            .await;
        if r.is_ok_and(|r| r.status() == reqwest::StatusCode::NO_CONTENT) {
            sent_blobs += 1;
        }
    }
    let missing: HashSet<String> = missing_blobs(state, &mut conn, &peer).await?.into_iter().collect();
    for (h, rel) in blob_paths(&mut conn, &peer, Some(&missing)).await? {
        let Ok(r) = http
            .get(format!("{base}/sync/v1/blob/{h}"))
            .header("x-sync-device", &me)
            .send()
            .await
        else {
            continue;
        };
        if r.status() != reqwest::StatusCode::OK {
            continue;
        }
        let Ok(bytes) = r.bytes().await else { continue };
        if let Some(data) = open_with(&peer, &bytes)
            && write_blob(state, &rel, &h, &data)
        {
            got.blobs += 1;
        }
    }
    if peer.urls.first() != Some(&base) {
        let rest: Vec<String> = peer.urls.iter().filter(|u| **u != base).take(7).cloned().collect();
        peer.urls = std::iter::once(base).chain(rest).collect();
    }
    peer.last_sync_at = Some(now_db());
    peer.last_error = None;
    peer.save(&mut conn, &state.cipher).await?;
    Ok(summary((sent_rows, sent_tombs, sent_blobs), &got))
}

/// Network-sync one peer under the sync lock; a failure the person can act
/// on is stored as the peer's `last_error`.
pub async fn sync_peer(state: &SharedState, peer_id: &str) -> SyncResult<Value> {
    let _guard = state.sync_lock.lock().await;
    let mut conn = state.pool.acquire().await?;
    let peer = peer_by_id(&mut conn, &state.cipher, peer_id).await?.ok_or_else(|| user("Device not found"))?;
    drop(conn);
    match network_sync(state, peer).await {
        Err(SyncFail::User(msg)) => {
            sqlx::query("UPDATE sync_peers SET last_error = ? WHERE id = ?")
                .bind(&msg)
                .bind(peer_id)
                .execute(&state.pool)
                .await?;
            Err(SyncFail::User(msg))
        }
        other => other,
    }
}

async fn auto_sync(state: SharedState, every: u64) {
    tokio::time::sleep(Duration::from_secs(every.min(15))).await;
    loop {
        if let Ok(mut conn) = state.pool.acquire().await
            && let Ok(all) = peers(&mut conn, &state.cipher).await
        {
            drop(conn);
            for p in all.into_iter().filter(|p| p.device_id.is_some()) {
                if let Err(SyncFail::Api(e)) = sync_peer(&state, &p.id).await {
                    tracing::warn!("automatic sync with {} failed: {e:?}", p.name);
                }
            }
        }
        tokio::time::sleep(Duration::from_secs(every)).await;
    }
}

// ── sync files ─────────────────────────────────────────────────────────

fn tar_add(tar: &mut tar::Builder<Vec<u8>>, name: &str, data: &[u8]) -> std::io::Result<()> {
    let mut h = tar::Header::new_ustar();
    h.set_size(data.len() as u64);
    h.set_mode(0o600);
    h.set_mtime(chrono::Utc::now().timestamp().max(0) as u64);
    h.set_cksum();
    tar.append_data(&mut h, name, data)
}

/// This device's changes for `peer` (and their files) as a `.hmsync` tar.
/// The file's bytes and its `{rows, tombstones, blobs}` counts.
pub async fn write_sync_file(state: &SharedState, peer: &Peer) -> SyncResult<(Vec<u8>, Value)> {
    let fernet = peer.fernet()?;
    let mut conn = state.pool.acquire().await?;
    let cs = export_changes(&mut conn, &state.cipher, peer, &Ids::new()).await?;
    let hashes: HashSet<String> = cs["rows"]
        .get("attachments")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|r| r.get("content_hash")?.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let blobs = blob_paths(&mut conn, peer, Some(&hashes)).await?;
    drop(conn);
    let io = |e: std::io::Error| SyncFail::Api(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
    let mut tar = tar::Builder::new(Vec::new());
    tar_add(&mut tar, "changeset.json.fernet", fernet.encrypt(cs.to_string().as_bytes()).as_bytes()).map_err(io)?;
    let mut sent_blobs = 0;
    for (h, rel) in blobs {
        if let Some(data) = read_blob(state, &rel) {
            tar_add(&mut tar, &format!("blobs/{h}.fernet"), fernet.encrypt(&data).as_bytes()).map_err(io)?;
            sent_blobs += 1;
        }
    }
    let (rows, tombstones) = changeset_size(&cs);
    let counts = json!({"rows": rows, "tombstones": tombstones, "blobs": sent_blobs});
    Ok((tar.into_inner().map_err(io)?, counts))
}

/// Apply a sync file from any paired (or pending) device of `household`.
pub async fn import_sync_file(state: &SharedState, household: &str, data: &[u8]) -> SyncResult<(Peer, Applied)> {
    let not_ours = || user("Not a Health Manager sync file");
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    let mut archive = tar::Archive::new(Cursor::new(data));
    for entry in archive.entries().map_err(|_| not_ours())? {
        let mut entry = entry.map_err(|_| not_ours())?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let name = entry.path().map_err(|_| not_ours())?.to_string_lossy().into_owned();
        let mut buf = Vec::new();
        entry.read_to_end(&mut buf).map_err(|_| not_ours())?;
        entries.push((name, buf));
    }
    let token = entries
        .iter()
        .find(|(n, _)| n == "changeset.json.fernet")
        .map(|(_, b)| b.clone())
        .ok_or_else(not_ours)?;
    let mut tx = state.pool.begin().await?;
    let (mut peer, plain) = identify(&mut tx, &state.cipher, &token, None).await?;
    let damaged = || user("The sync file is damaged");
    let cs: Value = serde_json::from_slice(&plain).map_err(|_| damaged())?;
    let sender = cs.get("from_device").and_then(Value::as_str).filter(|d| DEVICE.is_match(d));
    let sender = sender.ok_or_else(damaged)?.to_string();
    if sender == device_id(&mut tx).await? {
        return Err(user("This sync file was made on this device — import it on the other one"));
    }
    if peer.household_id != household {
        return Err(user("This sync file is for another household"));
    }
    peer.complete_pairing(&sender, cs.get("from_name").and_then(Value::as_str), None);
    let mut got = apply_changes(&mut tx, &state.cipher, &mut peer, &cs).await?;
    let missing: HashSet<String> = missing_blobs(state, &mut tx, &peer).await?.into_iter().collect();
    let wanted = blob_paths(&mut tx, &peer, Some(&missing)).await?;
    for (name, bytes) in &entries {
        let Some(h) = name.strip_prefix("blobs/").and_then(|n| n.strip_suffix(".fernet")) else { continue };
        let Some(rel) = wanted.get(h) else { continue };
        if let Some(data) = open_with(&peer, bytes)
            && write_blob(state, rel, h, &data)
        {
            got.blobs += 1;
        }
    }
    peer.last_sync_at = Some(now_db());
    peer.last_error = None;
    peer.save(&mut tx, &state.cipher).await?;
    tx.commit().await?;
    crate::routes::members::gc_unreferenced_files(state, std::mem::take(&mut got.gc_files)).await?;
    Ok((peer, got))
}

/// Folders "Save sync file" tries, in order.
pub fn export_dirs(state: &SharedState) -> Vec<std::path::PathBuf> {
    let mut dirs: Vec<std::path::PathBuf> = state.cfg.sync_export_dir.iter().cloned().collect();
    if cfg!(target_os = "android") {
        dirs.push("/storage/emulated/0/Download/HealthManager".into());
    } else if let Some(home) = std::env::var_os("HOME") {
        dirs.push(std::path::PathBuf::from(home).join("Downloads"));
    }
    dirs.push(state.cfg.data_dir.join("sync-exports"));
    dirs
}

/// Write the sync file into the first writable export folder.
pub async fn save_sync_file(state: &SharedState, peer: &Peer) -> SyncResult<(std::path::PathBuf, Value)> {
    let (data, counts) = write_sync_file(state, peer).await?;
    let mut conn = state.pool.acquire().await?;
    let name = sync_file_name(peer, &device_name(&mut conn).await?);
    drop(conn);
    for dir in export_dirs(state) {
        let dest = dir.join(&name);
        if std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&dest, &data)).is_ok() {
            let path = std::fs::canonicalize(&dest).unwrap_or(dest);
            return Ok((path, counts));
        }
    }
    Err(user("No folder to save the sync file in is writable"))
}

pub fn sync_file_name(peer: &Peer, my_name: &str) -> String {
    static UNSAFE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^A-Za-z0-9_-]+").unwrap());
    let safe = |s: &str| {
        let s = UNSAFE.replace_all(s, "-").trim_matches('-').to_string();
        if s.is_empty() { "device".to_string() } else { s }
    };
    let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
    format!("{}_to_{}_{stamp}.hmsync", safe(my_name), safe(&peer.name))
}

// ── LAN listener (`/sync/v1/*`) ────────────────────────────────────────

#[derive(Default)]
pub struct Listener {
    task: Option<(tokio::task::JoinHandle<()>, tokio::sync::oneshot::Sender<()>)>,
    /// Discovery responder and the automatic-sync timer.
    helpers: Vec<tokio::task::JoinHandle<()>>,
    error: Option<String>,
}

pub async fn listening(state: &SharedState) -> bool {
    let l = state.sync_listener.lock().await;
    l.task.as_ref().is_some_and(|(h, _)| !h.is_finished())
}

pub async fn listen_error(state: &SharedState) -> Option<String> {
    state.sync_listener.lock().await.error.clone()
}

pub async fn start_listener(state: &SharedState) {
    if !state.cfg.sync_listen {
        return;
    }
    let mut l = state.sync_listener.lock().await;
    if l.task.as_ref().is_some_and(|(h, _)| !h.is_finished()) {
        return;
    }
    let port = state.cfg.sync_port;
    match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Err(e) => {
            let msg = format!("Port {port} is in use: {e}");
            tracing::warn!("Sync listener not started: {msg}");
            l.error = Some(msg);
        }
        Ok(listener) => {
            let (tx, rx) = tokio::sync::oneshot::channel::<()>();
            let app = host_router(state.clone());
            let task = tokio::spawn(async move {
                let _ = axum::serve(listener, app)
                    .with_graceful_shutdown(async {
                        let _ = rx.await;
                    })
                    .await;
            });
            l.task = Some((task, tx));
            l.error = None;
            match tokio::net::UdpSocket::bind(("0.0.0.0", port)).await {
                Ok(udp) => l.helpers.push(tokio::spawn(crate::sync_discovery::respond(state.clone(), udp))),
                Err(e) => tracing::warn!("Sync discovery responder not started: {e}"),
            }
            if state.cfg.sync_interval_seconds > 0 {
                l.helpers.push(tokio::spawn(auto_sync(state.clone(), state.cfg.sync_interval_seconds)));
            }
            tracing::info!("Sync listener on port {port}");
        }
    }
}

pub async fn stop_listener(state: &SharedState) {
    let (task, helpers) = {
        let mut l = state.sync_listener.lock().await;
        (l.task.take(), std::mem::take(&mut l.helpers))
    };
    for h in helpers {
        h.abort();
    }
    if let Some((handle, stop)) = task {
        let _ = stop.send(());
        let abort = handle.abort_handle();
        if tokio::time::timeout(Duration::from_secs(5), handle).await.is_err() {
            abort.abort();
        }
    }
}

fn host_router(state: SharedState) -> Router {
    Router::new()
        .route("/sync/v1/pair", post(host_pair))
        .route("/sync/v1/hello", post(host_hello))
        .route("/sync/v1/exchange", post(host_exchange))
        .route("/sync/v1/blob/{hash}", get(host_get_blob).put(host_put_blob))
        .layer(DefaultBodyLimit::max(1024 * 1024 * 1024))
        .with_state(state)
}

fn forbidden() -> ApiError {
    ApiError::forbidden("Unknown device")
}

fn bad_request() -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "Bad request")
}

fn header_device(headers: &HeaderMap) -> Result<String, ApiError> {
    headers
        .get("x-sync-device")
        .and_then(|v| v.to_str().ok())
        .filter(|d| DEVICE.is_match(d))
        .map(String::from)
        .ok_or_else(forbidden)
}

fn sealed(peer: &Peer, v: &Value) -> Result<Response, ApiError> {
    let f = peer.fernet().map_err(|e| e.into_api(StatusCode::FORBIDDEN))?;
    Ok(([(header::CONTENT_TYPE, TOKEN)], f.encrypt(v.to_string().as_bytes())).into_response())
}

async fn open_request(
    state: &SharedState,
    conn: &mut SqliteConnection,
    headers: &HeaderMap,
    body: &[u8],
) -> Result<(String, Peer, Vec<u8>), ApiError> {
    let device = header_device(headers)?;
    let (peer, plain) = identify(conn, &state.cipher, body, Some(&device))
        .await
        .map_err(|e| e.into_api(StatusCode::FORBIDDEN))?;
    if peer.device_id.as_deref().is_some_and(|d| d != device) {
        return Err(forbidden());
    }
    Ok((device, peer, plain))
}

/// Start pairing with this device (it must be in "Add a device" mode):
/// swap X25519 public keys; both sides then show the same 6-digit number.
async fn host_pair(State(state): State<SharedState>, body: Bytes) -> Result<axum::Json<Value>, ApiError> {
    if !state.pairing.lock().map(|p| p.active()).unwrap_or(false) {
        return Err(ApiError::forbidden("This device is not adding a device right now"));
    }
    let body: Value = serde_json::from_slice(&body).map_err(|_| bad_request())?;
    let device = body.get("device_id").and_then(Value::as_str).filter(|d| DEVICE.is_match(d)).ok_or_else(bad_request)?;
    let their: [u8; 32] = body
        .get("pub")
        .and_then(Value::as_str)
        .and_then(crate::sync_pairing::unb64)
        .and_then(|b| b.try_into().ok())
        .ok_or_else(bad_request)?;
    let bad = |e: SyncFail| e.into_api(StatusCode::BAD_REQUEST);
    let mut conn = state.pool.acquire().await?;
    let me = device_id(&mut conn).await.map_err(bad)?;
    let my_name = device_name(&mut conn).await.map_err(bad)?;
    drop(conn);
    if device == me {
        return Err(bad_request());
    }
    let (secret, mine) = crate::sync_pairing::new_keypair();
    let (key, code) = crate::sync_pairing::derive(&secret, &their, device, &me, &their, &mine).ok_or_else(bad_request)?;
    let name = body.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or("Device");
    let urls: Vec<String> = body
        .get("urls")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).take(8).collect())
        .unwrap_or_default();
    {
        let mut p = state.pairing.lock().map_err(|_| bad_request())?;
        if p.session().is_some_and(|s| s.device_id != device) {
            return Err(ApiError::conflict("This device is pairing with another one"));
        }
        p.set_session(Some(crate::sync_pairing::Session::new(
            "incoming",
            device.to_string(),
            name.chars().take(100).collect(),
            urls,
            key,
            code,
        )));
    }
    Ok(axum::Json(json!({"device_id": me, "name": my_name, "pub": crate::sync_pairing::b64(&mine)})))
}

/// Completes a pairing started on this device; answers with our identity.
async fn host_hello(State(state): State<SharedState>, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let (device, mut peer, plain) = open_request(&state, &mut conn, &headers, &body).await?;
    let data: Value = serde_json::from_slice(&plain).map_err(|_| bad_request())?;
    let urls: Vec<String> = data
        .get("urls")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).take(8).collect())
        .unwrap_or_default();
    peer.complete_pairing(&device, data.get("name").and_then(Value::as_str), Some(urls));
    peer.save(&mut conn, &state.cipher).await.map_err(|e| e.into_api(StatusCode::BAD_REQUEST))?;
    let reply = json!({
        "device_id": device_id(&mut conn).await.map_err(|e| e.into_api(StatusCode::BAD_REQUEST))?,
        "name": device_name(&mut conn).await.map_err(|e| e.into_api(StatusCode::BAD_REQUEST))?,
    });
    sealed(&peer, &reply)
}

async fn host_exchange(State(state): State<SharedState>, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let (device, mut peer, plain) = open_request(&state, &mut tx, &headers, &body).await?;
    let cs: Value = serde_json::from_slice(&plain).map_err(|_| bad_request())?;
    if cs.get("from_device").and_then(Value::as_str) != Some(device.as_str()) {
        return Err(bad_request());
    }
    peer.complete_pairing(&device, cs.get("from_name").and_then(Value::as_str), None);
    let bad = |e: SyncFail| e.into_api(StatusCode::BAD_REQUEST);
    let got = apply_changes(&mut tx, &state.cipher, &mut peer, &cs).await.map_err(bad)?;
    let reply = json!({
        "changeset": export_changes(&mut tx, &state.cipher, &peer, &got.ids).await.map_err(bad)?,
        "need_blobs": missing_blobs(&state, &mut tx, &peer).await.map_err(bad)?,
    });
    peer.last_sync_at = Some(now_db());
    peer.last_error = None;
    peer.save(&mut tx, &state.cipher).await.map_err(bad)?;
    tx.commit().await?;
    crate::routes::members::gc_unreferenced_files(&state, got.gc_files).await?;
    sealed(&peer, &reply)
}

async fn blob_peer(state: &SharedState, headers: &HeaderMap) -> Result<Peer, ApiError> {
    let device = header_device(headers)?;
    let mut conn = state.pool.acquire().await?;
    peer_by_device(&mut conn, &state.cipher, &device)
        .await
        .map_err(|e| e.into_api(StatusCode::FORBIDDEN))?
        .ok_or_else(forbidden)
}

async fn blob_rel(state: &SharedState, peer: &Peer, hash: &str) -> Result<Option<String>, ApiError> {
    if !HASH.is_match(hash) {
        return Ok(None);
    }
    let mut conn = state.pool.acquire().await?;
    let only: HashSet<String> = [hash.to_string()].into();
    Ok(blob_paths(&mut conn, peer, Some(&only))
        .await
        .map_err(|e| e.into_api(StatusCode::BAD_REQUEST))?
        .remove(hash))
}

async fn host_get_blob(
    State(state): State<SharedState>,
    headers: HeaderMap,
    UrlPath(hash): UrlPath<String>,
) -> Result<Response, ApiError> {
    let peer = blob_peer(&state, &headers).await?;
    let data = blob_rel(&state, &peer, &hash).await?.and_then(|rel| read_blob(&state, &rel));
    let data = data.ok_or_else(|| ApiError::not_found("Not found"))?;
    let f = peer.fernet().map_err(|e| e.into_api(StatusCode::FORBIDDEN))?;
    Ok(([(header::CONTENT_TYPE, TOKEN)], f.encrypt(&data)).into_response())
}

async fn host_put_blob(
    State(state): State<SharedState>,
    headers: HeaderMap,
    UrlPath(hash): UrlPath<String>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    let peer = blob_peer(&state, &headers).await?;
    let data = open_with(&peer, &body).ok_or_else(forbidden)?;
    let rel = blob_rel(&state, &peer, &hash).await?;
    match rel {
        Some(rel) if write_blob(&state, &rel, &hash, &data) => Ok(StatusCode::NO_CONTENT),
        _ => Err(ApiError::new(StatusCode::BAD_REQUEST, "Unexpected file")),
    }
}

/// Decode a standard or URL-safe base64 Fernet key check (pairing codes
/// are produced by either backend).
pub fn valid_key(key: &str) -> bool {
    URL_SAFE.decode(key).is_ok_and(|b| b.len() == 32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn margin_and_codes() {
        assert_eq!(minus_margin("2026-01-01 00:00:03.250"), "2025-12-31 23:59:58.250");
        let key = new_sync_key();
        assert!(valid_key(&key));
        let dev = uuid_hex();
        let code = make_code(&dev, "Desk", &key, &["http://10.0.0.2:8766".into(), "nope".into()]);
        let parsed = parse_code(&format!("{}\n {}", &code[..20], &code[20..])).unwrap();
        assert_eq!(parsed.device_id, dev);
        assert_eq!(parsed.name, "Desk");
        assert_eq!(parsed.urls, vec!["http://10.0.0.2:8766".to_string()]);
        assert!(matches!(parse_code("hello"), Err(SyncFail::User(m)) if m.contains("Not a")));
        assert!(matches!(parse_code("hmsync1:!!!"), Err(SyncFail::User(m)) if m.contains("damaged")));
        assert_eq!(later(Some("b".into()), Some("a")), Some("b".into()));
        assert_eq!(later(None, Some("a")), Some("a".into()));
    }
}
