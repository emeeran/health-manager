//! Encrypted backup archives and the restore handoff (port of
//! `app/services/backup_service.py`). Archive format is shared with the
//! Python backend: a gzipped tar of `health.db` (a consistent snapshot) plus
//! `attachments/...`, Fernet-encrypted with the primary key, named
//! `backup_YYYYMMDD_HHMMSS.tar.gz.enc` under `<data_dir>/backups`.
//!
//! Restore is two-step: the API writes `<data_dir>/.restore-request`;
//! `apply_pending_restore` runs at the next start before the database is
//! opened, validates everything on a staged copy, keeps the old DB as a
//! safety copy, and records the outcome in `.restore-result`.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{Duration, SystemTime};

use regex::Regex;
use serde_json::{Map, Value, json};
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};

use crate::Config;
use crate::crypto::Cipher;
use crate::pyjson;

static ARCHIVE_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^backup_\d{8}_\d{6}\.tar\.gz\.enc$").expect("valid regex"));

/// Errors in Python's terms: ValueError → 400, FileNotFoundError → 404.
#[derive(Debug)]
pub enum BackupError {
    Invalid(String),
    NotFound,
    Io(String),
}

impl std::fmt::Display for BackupError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BackupError::Invalid(m) | BackupError::Io(m) => f.write_str(m),
            BackupError::NotFound => f.write_str("Backup not found"),
        }
    }
}

impl From<std::io::Error> for BackupError {
    fn from(e: std::io::Error) -> Self {
        BackupError::Io(e.to_string())
    }
}

type Result<T> = std::result::Result<T, BackupError>;

pub fn backups_dir(cfg: &Config) -> PathBuf {
    cfg.data_dir.join("backups")
}
fn request_file(cfg: &Config) -> PathBuf {
    cfg.data_dir.join(".restore-request")
}
fn result_file(cfg: &Config) -> PathBuf {
    cfg.data_dir.join(".restore-result")
}
fn state_file(cfg: &Config) -> PathBuf {
    backups_dir(cfg).join(".backup_state.json")
}

fn stamp() -> String {
    chrono::Local::now().format("%Y%m%d_%H%M%S").to_string()
}

async fn open_file(path: &Path, create: bool) -> std::result::Result<SqliteConnection, sqlx::Error> {
    SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(path).create_if_missing(create)).await
}

/// Consistent copy of a live SQLite DB (WAL folded in) via `VACUUM INTO`.
async fn snapshot_to(src: &Path, dest: &Path) -> Result<()> {
    let _ = std::fs::remove_file(dest);
    let mut conn = open_file(src, false).await.map_err(|e| BackupError::Io(e.to_string()))?;
    sqlx::query("VACUUM INTO ?")
        .bind(dest.to_string_lossy().into_owned())
        .execute(&mut conn)
        .await
        .map_err(|e| BackupError::Io(e.to_string()))?;
    conn.close().await.ok();
    Ok(())
}

fn files_under(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            match e.file_type() {
                Ok(t) if t.is_dir() => stack.push(p),
                Ok(t) if t.is_file() => out.push(p),
                _ => {}
            }
        }
    }
    out.sort();
    out
}

fn append(tar: &mut tar::Builder<impl std::io::Write>, name: &str, data: &[u8]) -> Result<()> {
    let mut header = tar::Header::new_gnu();
    header.set_size(data.len() as u64);
    header.set_mode(0o644);
    header.set_cksum();
    tar.append_data(&mut header, name, data)?;
    Ok(())
}

/// Write `backups/backup_YYYYMMDD_HHMMSS.tar.gz.enc`; return its path.
pub async fn create_backup(cfg: &Config, cipher: &Cipher) -> Result<PathBuf> {
    let dir = backups_dir(cfg);
    std::fs::create_dir_all(&dir)?;
    let tmp = cfg.data_dir.join(format!(".snapshot-{}.db", uuid::Uuid::new_v4().simple()));
    snapshot_to(&cfg.database_path, &tmp).await?;
    let db_bytes = std::fs::read(&tmp);
    let _ = std::fs::remove_file(&tmp);
    let db_bytes = db_bytes?;
    let storage = cfg.storage_path.clone();
    let cipher_bytes = {
        let gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
        let mut tar = tar::Builder::new(gz);
        append(&mut tar, "health.db", &db_bytes)?;
        for path in files_under(&storage) {
            let rel = path.strip_prefix(&storage).expect("under root").to_string_lossy().replace('\\', "/");
            append(&mut tar, &format!("attachments/{rel}"), &std::fs::read(&path)?)?;
        }
        let gz = tar.into_inner()?;
        cipher.encrypt_bytes(&gz.finish()?)
    };
    let dest = dir.join(format!("backup_{}.tar.gz.enc", stamp()));
    std::fs::write(&dest, cipher_bytes)?;
    Ok(dest)
}

fn local_iso(t: SystemTime) -> String {
    let dt: chrono::DateTime<chrono::Local> = t.into();
    let micros = dt.timestamp_subsec_micros();
    if micros == 0 {
        dt.format("%Y-%m-%dT%H:%M:%S").to_string()
    } else {
        format!("{}.{micros:06}", dt.format("%Y-%m-%dT%H:%M:%S"))
    }
}

/// Newest first: `{filename, size_bytes, created_at}` (local mtime).
pub fn list_backups(cfg: &Config) -> Vec<Value> {
    let Ok(entries) = std::fs::read_dir(backups_dir(cfg)) else { return Vec::new() };
    let mut found: Vec<(String, std::fs::Metadata)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            (name.starts_with("backup_") && name.ends_with(".tar.gz.enc")).then(|| Some((name, e.metadata().ok()?)))?
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found
        .into_iter()
        .map(|(name, meta)| {
            json!({
                "filename": name,
                "size_bytes": meta.len(),
                "created_at": meta.modified().map(local_iso).unwrap_or_default(),
            })
        })
        .collect()
}

/// Validated archive name → its path.
pub fn archive_path(cfg: &Config, filename: &str) -> Result<PathBuf> {
    if !ARCHIVE_NAME.is_match(filename) {
        return Err(BackupError::Invalid("Invalid backup filename".into()));
    }
    let path = backups_dir(cfg).join(filename);
    if !path.is_file() {
        return Err(BackupError::NotFound);
    }
    Ok(path)
}

fn decrypt_or_raise(cipher: &Cipher, data: &[u8]) -> Result<Vec<u8>> {
    cipher
        .decrypt_bytes(data)
        .ok_or_else(|| BackupError::Invalid("Backup was encrypted with a different key".into()))
}

/// Decrypted (gzipped tar) bytes of an archive.
pub fn read_backup(cfg: &Config, cipher: &Cipher, filename: &str) -> Result<Vec<u8>> {
    decrypt_or_raise(cipher, &std::fs::read(archive_path(cfg, filename)?)?)
}

/// Raise unless the tar contains an intact-looking SQLite `health.db`.
pub fn validate_archive(tar_gz: &[u8]) -> Result<()> {
    let mut ar = tar::Archive::new(flate2::read::GzDecoder::new(tar_gz));
    let entries = ar.entries().map_err(|e| BackupError::Invalid(e.to_string()))?;
    for entry in entries {
        let mut entry = entry.map_err(|e| BackupError::Invalid(e.to_string()))?;
        if entry.path().map(|p| p == Path::new("health.db")).unwrap_or(false) {
            let mut head = [0u8; 16];
            let n = entry.read(&mut head).unwrap_or(0);
            if n < 16 || &head != b"SQLite format 3\0" {
                return Err(BackupError::Invalid("health.db is not a SQLite database".into()));
            }
            return Ok(());
        }
    }
    Err(BackupError::Invalid("Archive does not contain health.db".into()))
}

/// Extract into `dest` (created); rejects absolute / `..` member names.
pub fn extract_archive(tar_gz: &[u8], dest: &Path) -> Result<Vec<PathBuf>> {
    std::fs::create_dir_all(dest)?;
    let mut written = Vec::new();
    let mut ar = tar::Archive::new(flate2::read::GzDecoder::new(tar_gz));
    for entry in ar.entries().map_err(|e| BackupError::Invalid(e.to_string()))? {
        let mut entry = entry.map_err(|e| BackupError::Invalid(e.to_string()))?;
        let name = entry.path().map_err(|e| BackupError::Invalid(e.to_string()))?.into_owned();
        if name.is_absolute() || name.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
            return Err(BackupError::Invalid(format!("Unsafe archive member: {}", name.display())));
        }
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let out = dest.join(&name);
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut data = Vec::new();
        entry.read_to_end(&mut data)?;
        std::fs::write(&out, data)?;
        written.push(out);
    }
    Ok(written)
}

pub fn request_restore(cfg: &Config, filename: &str) -> Result<()> {
    archive_path(cfg, filename)?;
    std::fs::create_dir_all(&cfg.data_dir)?;
    std::fs::write(request_file(cfg), format!("{filename}\n"))?;
    Ok(())
}

pub fn pending_restore(cfg: &Config) -> Option<String> {
    let s = std::fs::read_to_string(request_file(cfg)).ok()?;
    let s = s.trim();
    (!s.is_empty()).then(|| s.to_string())
}

pub fn cancel_restore(cfg: &Config) -> bool {
    std::fs::remove_file(request_file(cfg)).is_ok()
}

pub fn last_restore_result(cfg: &Config) -> Option<Value> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(result_file(cfg)).ok()?).ok()?;
    v.is_object().then_some(v)
}

fn write_result(cfg: &Config, status: &str, filename: &str, error: Option<String>) -> Value {
    let mut v = json!({
        "status": status,
        "filename": filename,
        "at": chrono::Local::now().format("%Y-%m-%dT%H:%M:%S").to_string(),
    });
    if let Some(e) = error {
        v["error"] = json!(e);
    }
    let _ = std::fs::create_dir_all(&cfg.data_dir);
    if std::fs::write(result_file(cfg), pyjson::dumps(&v, pyjson::DEFAULT)).is_err() {
        tracing::warn!("Could not write restore result file");
    }
    v
}

async fn integrity_ok(path: &Path) -> bool {
    let Ok(mut conn) = open_file(path, false).await else { return false };
    let r: std::result::Result<String, _> = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&mut conn).await;
    conn.close().await.ok();
    r.is_ok_and(|s| s == "ok")
}

/// Apply a queued restore. Must run before the database is opened. The
/// request is always consumed so a bad archive cannot wedge every start.
pub async fn apply_pending_restore(cfg: &Config, cipher: &Cipher) -> Option<Value> {
    let filename = pending_restore(cfg)?;
    let _ = std::fs::remove_file(request_file(cfg));
    let live = cfg.database_path.clone();
    let attachments = cfg.storage_path.clone();
    let stamp = stamp();
    let parent = live.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
    let staging = parent.join(format!(".restore-staging-{stamp}"));
    let mut db_swapped = false;
    let outcome: Result<()> = async {
        let tar_gz = decrypt_or_raise(cipher, &std::fs::read(archive_path(cfg, &filename)?)?)?;
        validate_archive(&tar_gz)?;
        extract_archive(&tar_gz, &staging)?;
        let staged = staging.join("health.db");
        if !integrity_ok(&staged).await {
            return Err(BackupError::Invalid("Backup database failed its integrity check".into()));
        }
        if live.exists() {
            std::fs::create_dir_all(backups_dir(cfg))?;
            snapshot_to(&live, &backups_dir(cfg).join(format!("backup_prerestore_{stamp}.db"))).await?;
        }
        std::fs::create_dir_all(&parent)?;
        std::fs::rename(&staged, &live)?;
        db_swapped = true;
        for suffix in ["-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", live.display()));
        }
        let staged_att = staging.join("attachments");
        if staged_att.is_dir() {
            let old = attachments.with_file_name(format!(".attachments-prerestore-{stamp}"));
            if attachments.exists() {
                std::fs::rename(&attachments, &old)?;
            }
            if std::fs::rename(&staged_att, &attachments).is_err() {
                copy_tree(&staged_att, &attachments)?;
            }
            let _ = std::fs::remove_dir_all(&old);
        }
        Ok(())
    }
    .await;
    let _ = std::fs::remove_dir_all(&staging);
    Some(match outcome {
        Ok(()) => {
            tracing::info!("Restored data from {filename}");
            write_result(cfg, "ok", &filename, None)
        }
        Err(e) if db_swapped => {
            tracing::error!("Restore of {filename}: database restored, attachments failed: {e}");
            write_result(cfg, "failed", &filename, Some(format!("Database restored, but attachments were not: {e}")))
        }
        Err(e) => {
            tracing::error!("Restore of {filename} failed; live data left untouched: {e}");
            write_result(cfg, "failed", &filename, Some(e.to_string()))
        }
    })
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    for file in files_under(from) {
        let dest = to.join(file.strip_prefix(from).expect("under root"));
        if let Some(p) = dest.parent() {
            std::fs::create_dir_all(p)?;
        }
        std::fs::copy(&file, &dest)?;
    }
    Ok(())
}

// ── scheduler support ─────────────────────────────────────────────────

pub fn read_state(cfg: &Config) -> Map<String, Value> {
    std::fs::read_to_string(state_file(cfg))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

pub fn write_state(cfg: &Config, state: &Map<String, Value>) {
    let _ = std::fs::create_dir_all(backups_dir(cfg));
    if std::fs::write(state_file(cfg), pyjson::dumps(&Value::Object(state.clone()), pyjson::DEFAULT)).is_err() {
        tracing::warn!("Could not write backup state file");
    }
}

fn older_than(meta: &std::fs::Metadata, days: i64) -> bool {
    let age = Duration::from_secs((days.max(0) as u64) * 86400);
    meta.modified().ok().and_then(|m| SystemTime::now().duration_since(m).ok()).is_some_and(|d| d > age)
}

/// Delete `backup_*` files older than `days` (mtime). Returns the count.
pub fn prune_old_archives(cfg: &Config, days: i64) -> usize {
    let Ok(entries) = std::fs::read_dir(backups_dir(cfg)) else { return 0 };
    let mut deleted = 0;
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if let Ok(meta) = e.metadata()
            && meta.is_file()
            && name.starts_with("backup_")
            && older_than(&meta, days)
        {
            match std::fs::remove_file(e.path()) {
                Ok(()) => deleted += 1,
                Err(_) => tracing::warn!("Could not delete old backup: {}", e.path().display()),
            }
        }
    }
    deleted
}

/// Copy into BACKUP_COPY_DIR (temp name, then rename) and prune old copies.
pub fn copy_offsite(cfg: &Config, archive: &Path) -> std::io::Result<()> {
    let Some(target) = &cfg.backup_copy_dir else { return Ok(()) };
    if !target.is_dir() {
        return Err(std::io::Error::other(format!("Backup copy folder not found: {}", target.display())));
    }
    let name = archive.file_name().expect("archive name").to_string_lossy().into_owned();
    let partial = target.join(format!(".{name}.partial"));
    std::fs::copy(archive, &partial)?;
    std::fs::rename(&partial, target.join(&name))?;
    for e in std::fs::read_dir(target)?.flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if let Ok(meta) = e.metadata()
            && meta.is_file()
            && ARCHIVE_NAME.is_match(&n)
            && older_than(&meta, cfg.backup_retention_days)
        {
            std::fs::remove_file(e.path())?;
        }
    }
    Ok(())
}
