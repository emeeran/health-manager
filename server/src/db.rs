//! SQLite access in the Python backend's on-disk format, so a database (or
//! a backup of one) moves between the desktop and Android apps unchanged:
//!
//! - UUIDs are CHAR(32) lowercase hex (SQLAlchemy `Uuid` on SQLite);
//! - datetimes are naive-UTC text `YYYY-MM-DD HH:MM:SS.ffffff`
//!   (`created_at` defaults to CURRENT_TIMESTAMP, without the fraction);
//! - booleans are 0/1; dates are `YYYY-MM-DD`.
//!
//! A fresh database gets the schema of the alembic head the Python backend
//! is at (`schema/head.sql`) and is stamped with that revision; a database
//! at any other revision is refused rather than guessed at.

use std::path::Path;
use std::str::FromStr;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};

use crate::crypto::Cipher;

/// `backend/alembic/versions` head that `schema/head.sql` was generated from.
pub const ALEMBIC_HEAD: &str = "fe5f6a7b8c9d";
const HEAD_SQL: &str = include_str!("../schema/head.sql");

/// Every EncryptedText column, per table (see `backend/app/models`).
pub const ENCRYPTED_COLUMNS: &[(&str, &[&str])] = &[
    ("allergies", &["substance", "reaction"]),
    ("appointments", &["location", "notes"]),
    ("attachments", &["original_name"]),
    ("condition_episodes", &["notes"]),
    ("lab_results", &["result", "ref_value", "note"]),
    ("medications", &["provider_name", "notes"]),
    (
        "family_members",
        &[
            "phone",
            "address",
            "medical_history",
            "family_medical_history",
            "current_medications",
            "emergency_contact_name",
            "emergency_contact_phone",
        ],
    ),
    ("providers", &["phone"]),
    (
        "health_records",
        &[
            "clinical_data",
            "diagnosis",
            "investigations",
            "prescription_text",
            "summary",
            "doctor_name",
        ],
    ),
];

pub async fn open(path: &Path) -> Result<SqlitePool, String> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    let url = format!("sqlite://{}", path.display());
    let opts = SqliteConnectOptions::from_str(&url)
        .map_err(|e| e.to_string())?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(30))
        // Deliberately OFF, matching the Python backend (docs/PLAN.md).
        .foreign_keys(false);
    SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(opts)
        .await
        .map_err(|e| format!("open {}: {e}", path.display()))
}

/// Create the schema on a fresh database; refuse unknown revisions.
pub async fn init_schema(pool: &SqlitePool) -> Result<(), String> {
    let has_version: bool = sqlx::query_scalar(
        "SELECT count(*) > 0 FROM sqlite_master WHERE type='table' AND name='alembic_version'",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;
    if has_version {
        let rev: Option<String> = sqlx::query_scalar("SELECT version_num FROM alembic_version")
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?;
        return match rev.as_deref() {
            Some(ALEMBIC_HEAD) => Ok(()),
            other => Err(format!(
                "database is at schema revision {other:?}, this build expects {ALEMBIC_HEAD}. \
                 Open it once with a matching Health Manager release to migrate it."
            )),
        };
    }
    let has_tables: bool = sqlx::query_scalar(
        "SELECT count(*) > 0 FROM sqlite_master WHERE type='table' AND name='users'",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;
    if has_tables {
        return Err(
            "database has tables but no alembic_version; refusing to guess its schema".into(),
        );
    }
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    sqlx::raw_sql(HEAD_SQL)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("create schema: {e}"))?;
    sqlx::query("INSERT INTO alembic_version (version_num) VALUES (?)")
        .bind(ALEMBIC_HEAD)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())
}

/// Refuse to start when no configured key decrypts the sampled encrypted
/// values (port of `app/core/key_check.py`).
pub async fn verify_encryption_key(pool: &SqlitePool, cipher: &Cipher) -> Result<(), String> {
    let mut samples: Vec<String> = Vec::new();
    'tables: for (table, columns) in ENCRYPTED_COLUMNS {
        for column in *columns {
            let sql = format!(
                r#"SELECT "{column}" FROM "{table}" WHERE "{column}" LIKE 'gAAAAA%' LIMIT 3"#
            );
            let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
                .fetch_all(pool)
                .await
                .map_err(|e| e.to_string())?;
            samples.extend(rows.iter().filter_map(|r| r.try_get::<String, _>(0).ok()));
            if samples.len() >= 30 {
                break 'tables;
            }
        }
    }
    if samples.is_empty() {
        return Ok(());
    }
    let failed = samples.iter().filter(|s| !cipher.is_decryptable(s)).count();
    if failed == samples.len() {
        return Err(
            "ENCRYPTION_KEY does not match the existing data: none of the sampled \
                    encrypted values can be decrypted. Restore the original ENCRYPTION_KEY — \
                    do not start the app with a new key, or new edits will be encrypted under it."
                .into(),
        );
    }
    if failed > 0 {
        tracing::warn!(
            "{failed} of {} sampled encrypted values could not be decrypted",
            samples.len()
        );
    }
    Ok(())
}

/// Current UTC time in SQLAlchemy's SQLite DateTime storage format.
pub fn now_db() -> String {
    to_db(chrono::Utc::now().naive_utc())
}

pub fn to_db(dt: chrono::NaiveDateTime) -> String {
    dt.format("%Y-%m-%d %H:%M:%S%.6f").to_string()
}

pub fn parse_db(s: &str) -> Option<chrono::NaiveDateTime> {
    chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f").ok()
}

/// Stored datetime → API form (`UTCDateTime`): ISO, `Z`, fraction only when
/// non-zero (Python's `isoformat()`).
pub fn iso_z(stored: &str) -> String {
    match parse_db(stored) {
        Some(dt) => {
            let micros = dt.and_utc().timestamp_subsec_micros();
            if micros == 0 {
                dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
            } else {
                format!("{}.{micros:06}Z", dt.format("%Y-%m-%dT%H:%M:%S"))
            }
        }
        None => stored.to_string(),
    }
}

/// 32-hex storage id → hyphenated API id.
pub fn api_id(hex: &str) -> String {
    uuid::Uuid::parse_str(hex)
        .map(|u| u.hyphenated().to_string())
        .unwrap_or_else(|_| hex.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn datetime_formats_match_python() {
        assert_eq!(iso_z("2026-12-13 06:44:00"), "2026-12-13T06:44:00Z");
        assert_eq!(
            iso_z("2026-12-20 06:44:00.852770"),
            "2026-12-20T06:44:00.852770Z"
        );
        assert_eq!(iso_z("2026-12-20 06:44:00.000000"), "2026-12-20T06:44:00Z");
        let dt = parse_db("2026-12-20 06:44:00.852770").unwrap();
        assert_eq!(to_db(dt), "2026-12-20 06:44:00.852770");
        assert_eq!(
            api_id("ee087b4223a44c7ba2de49da74ec463c"),
            "ee087b42-23a4-4c7b-a2de-49da74ec463c"
        );
    }

    #[tokio::test]
    async fn fresh_db_gets_head_schema_and_reopens() {
        let dir = std::env::temp_dir().join(format!("hm-db-{}", uuid::Uuid::new_v4().simple()));
        let path = dir.join("h.db");
        let pool = open(&path).await.unwrap();
        init_schema(&pool).await.unwrap();
        init_schema(&pool).await.unwrap(); // idempotent
        sqlx::query("UPDATE alembic_version SET version_num='old'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(init_schema(&pool).await.unwrap_err().contains("\"old\""));
        pool.close().await;
        std::fs::remove_dir_all(dir).unwrap();
    }
}
