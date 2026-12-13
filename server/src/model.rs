//! Row helpers shared by the routers: typed SQL values for dynamic
//! INSERT/UPDATE, and row → response-JSON conversion in the Python
//! response formats (hyphenated UUIDs, `Z` timestamps, decrypted columns).

use serde_json::{Map, Value, json};
use sqlx::sqlite::{SqliteArguments, SqliteRow};
use sqlx::{Row, Sqlite, SqliteConnection};

use crate::crypto::Cipher;
use crate::db::{api_id, iso_z};
use crate::error::ApiResult;

/// A bindable SQLite value.
#[derive(Clone, Debug, PartialEq)]
pub enum Val {
    Null,
    Text(String),
    Int(i64),
    Float(f64),
}

impl From<Option<String>> for Val {
    fn from(v: Option<String>) -> Self {
        v.map(Val::Text).unwrap_or(Val::Null)
    }
}
impl From<String> for Val {
    fn from(v: String) -> Self {
        Val::Text(v)
    }
}
impl From<&str> for Val {
    fn from(v: &str) -> Self {
        Val::Text(v.to_string())
    }
}
impl From<bool> for Val {
    fn from(v: bool) -> Self {
        Val::Int(v as i64)
    }
}
impl From<i64> for Val {
    fn from(v: i64) -> Self {
        Val::Int(v)
    }
}
impl From<Option<i64>> for Val {
    fn from(v: Option<i64>) -> Self {
        v.map(Val::Int).unwrap_or(Val::Null)
    }
}
impl From<f64> for Val {
    fn from(v: f64) -> Self {
        Val::Float(v)
    }
}
impl From<Option<f64>> for Val {
    fn from(v: Option<f64>) -> Self {
        v.map(Val::Float).unwrap_or(Val::Null)
    }
}

pub type Query<'q> = sqlx::query::Query<'q, Sqlite, SqliteArguments>;

pub fn bind(q: Query<'_>, v: Val) -> Query<'_> {
    match v {
        Val::Null => q.bind(None::<String>),
        Val::Text(s) => q.bind(s),
        Val::Int(i) => q.bind(i),
        Val::Float(f) => q.bind(f),
    }
}

/// Run SQL assembled from compile-time identifiers with bound values.
pub async fn exec(conn: &mut SqliteConnection, sql: String, vals: Vec<Val>) -> ApiResult<u64> {
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql));
    for v in vals {
        q = bind(q, v);
    }
    Ok(q.execute(conn).await?.rows_affected())
}

/// INSERT `cols` (column names are code constants, never request input).
pub async fn insert(conn: &mut SqliteConnection, table: &str, cols: Vec<(&str, Val)>) -> ApiResult<()> {
    let names: Vec<&str> = cols.iter().map(|(n, _)| *n).collect();
    let marks = vec!["?"; names.len()].join(", ");
    let sql = format!("INSERT INTO {table} ({}) VALUES ({marks})", names.join(", "));
    exec(conn, sql, cols.into_iter().map(|(_, v)| v).collect()).await?;
    Ok(())
}

/// UPDATE `cols` on the row with `id`; no-op when `cols` is empty.
pub async fn update(conn: &mut SqliteConnection, table: &str, id: &str, cols: Vec<(&str, Val)>) -> ApiResult<()> {
    if cols.is_empty() {
        return Ok(());
    }
    let sets: Vec<String> = cols.iter().map(|(n, _)| format!("{n} = ?")).collect();
    let sql = format!("UPDATE {table} SET {} WHERE id = ?", sets.join(", "));
    let mut vals: Vec<Val> = cols.into_iter().map(|(_, v)| v).collect();
    vals.push(Val::Text(id.to_string()));
    exec(conn, sql, vals).await?;
    Ok(())
}

pub async fn fetch_by_id(conn: &mut SqliteConnection, table: &str, id: &str) -> ApiResult<Option<SqliteRow>> {
    Ok(sqlx::query(sqlx::AssertSqlSafe(format!("SELECT * FROM {table} WHERE id = ?")))
        .bind(id)
        .fetch_optional(conn)
        .await?)
}

/// How a column appears in the response.
#[derive(Clone, Copy, Debug)]
pub enum Out {
    Text,
    /// EncryptedText, decrypted.
    Enc,
    /// UUID (hyphenated); NULL → null.
    Id,
    /// Date text as stored.
    Date,
    /// TIME → "HH:MM:SS[.ffffff]".
    Time,
    /// DATETIME → UTCDateTime ("…Z").
    DateTime,
    /// DATETIME rendered naive (plain `datetime` fields, no `Z`).
    NaiveDateTime,
    Bool,
    Int,
    Float,
}

/// Column (as stored) → JSON value.
pub fn cell(row: &SqliteRow, name: &str, out: Out, cipher: &Cipher) -> Value {
    match out {
        Out::Text | Out::Date => json!(row.try_get::<Option<String>, _>(name).ok().flatten()),
        Out::Enc => json!(cipher.decrypt_opt(row.try_get::<Option<String>, _>(name).ok().flatten())),
        Out::Id => json!(row.try_get::<Option<String>, _>(name).ok().flatten().map(|s| api_id(&s))),
        Out::Time => json!(row.try_get::<Option<String>, _>(name).ok().flatten().map(|s| iso_time(&s))),
        Out::DateTime => json!(row.try_get::<Option<String>, _>(name).ok().flatten().map(|s| iso_z(&s))),
        Out::NaiveDateTime => {
            json!(row.try_get::<Option<String>, _>(name).ok().flatten().map(|s| iso_naive(&s)))
        }
        Out::Bool => json!(row.try_get::<Option<i64>, _>(name).ok().flatten().map(|i| i != 0)),
        Out::Int => json!(row.try_get::<Option<i64>, _>(name).ok().flatten()),
        Out::Float => json!(row.try_get::<Option<f64>, _>(name).ok().flatten()),
    }
}

/// Columns → JSON object, in the given order.
pub fn object(row: &SqliteRow, cols: &[(&str, Out)], cipher: &Cipher) -> Map<String, Value> {
    cols.iter().map(|(n, o)| (n.to_string(), cell(row, n, *o, cipher))).collect()
}

/// Stored TIME → Python `time.isoformat()`.
pub fn iso_time(stored: &str) -> String {
    match chrono::NaiveTime::parse_from_str(stored, "%H:%M:%S%.f") {
        Ok(t) => {
            let micros = t.format("%6f").to_string();
            if micros == "000000" {
                t.format("%H:%M:%S").to_string()
            } else {
                format!("{}.{micros}", t.format("%H:%M:%S"))
            }
        }
        Err(_) => stored.to_string(),
    }
}

/// Stored DATETIME → Python naive `isoformat()` (no zone suffix).
pub fn iso_naive(stored: &str) -> String {
    let z = iso_z(stored);
    z.strip_suffix('Z').map(str::to_string).unwrap_or(z)
}

pub fn get_s(row: &SqliteRow, name: &str) -> String {
    row.try_get::<Option<String>, _>(name).ok().flatten().unwrap_or_default()
}

pub fn get_opt(row: &SqliteRow, name: &str) -> Option<String> {
    row.try_get::<Option<String>, _>(name).ok().flatten()
}

pub fn get_bool(row: &SqliteRow, name: &str) -> bool {
    row.try_get::<Option<i64>, _>(name).ok().flatten().unwrap_or(0) != 0
}

pub fn get_f(row: &SqliteRow, name: &str) -> Option<f64> {
    row.try_get::<Option<f64>, _>(name).ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_render_like_python() {
        assert_eq!(iso_time("09:30:00.000000"), "09:30:00");
        assert_eq!(iso_time("09:30:00.250000"), "09:30:00.250000");
        assert_eq!(iso_naive("2026-01-02 03:04:05.000000"), "2026-01-02T03:04:05");
    }
}
