//! Settings, read from the same environment variables as the Python
//! backend (`backend/app/core/config.py`) so either server can run against
//! one data directory.

use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct Config {
    pub app_env: String,
    pub secret_key: String,
    pub encryption_key: String,
    /// Path of the SQLite file (the `sqlite+aiosqlite:///` prefix stripped).
    pub database_path: PathBuf,
    /// None = open only until the first account exists.
    pub allow_registration: Option<bool>,
    pub storage_path: PathBuf,
    /// Serve the built SPA same-origin when set.
    pub frontend: Option<crate::routes::spa::Frontend>,
    pub access_token_minutes: i64,
    pub refresh_token_days: i64,
    pub max_file_size_mb: u64,
    pub rate_limit_auth: usize,
    pub rate_limit_window_seconds: u64,
    /// Refill alerts when supply ends within this many days.
    pub refill_alert_days: i64,
    /// Python's cwd-relative `data/`: backups, restore request/result.
    pub data_dir: PathBuf,
    /// Second folder every new backup archive is copied to.
    pub backup_copy_dir: Option<PathBuf>,
    pub backup_retention_days: i64,
    /// Run the periodic jobs (`jobs.rs`).
    pub run_scheduler: bool,
    /// Device sync listener port on all interfaces (docs/SYNC.md).
    pub sync_port: u16,
    /// false: never open the sync listener.
    pub sync_listen: bool,
    /// Base URLs for pairing codes instead of the detected LAN address.
    pub sync_advertise_urls: Vec<String>,
    /// First choice for "Save sync file" (else Downloads, else
    /// `data_dir/sync-exports`).
    pub sync_export_dir: Option<PathBuf>,
    /// Sync with every paired device this often while Wi-Fi sync is on
    /// (0 = only when asked).
    pub sync_interval_seconds: u64,
    /// host:port list a device search queries instead of LAN broadcast.
    pub sync_discovery_targets: Vec<String>,
}

impl Config {
    pub fn is_production(&self) -> bool {
        self.app_env == "production"
    }

    /// Build from the process environment (with the Python defaults).
    pub fn from_env() -> Result<Self, String> {
        let get = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        let database_url =
            get("DATABASE_URL").unwrap_or_else(|| "sqlite+aiosqlite:///./data/health.db".into());
        let serve = get("SERVE_FRONTEND")
            .map(|v| parse_bool(&v))
            .transpose()?
            .unwrap_or(false);
        let cfg = Config {
            app_env: get("APP_ENV").unwrap_or_else(|| "development".into()),
            secret_key: get("SECRET_KEY").unwrap_or_default(),
            encryption_key: get("ENCRYPTION_KEY").unwrap_or_default(),
            database_path: sqlite_path(&database_url)?,
            allow_registration: get("ALLOW_REGISTRATION")
                .map(|v| parse_bool(&v))
                .transpose()?,
            storage_path: PathBuf::from(
                get("STORAGE_PATH").unwrap_or_else(|| "./data/attachments".into()),
            ),
            frontend: serve.then(|| {
                crate::routes::spa::Frontend::Dir(PathBuf::from(
                    get("FRONTEND_DIST").unwrap_or_else(|| "frontend".into()),
                ))
            }),
            access_token_minutes: get("ACCESS_TOKEN_MINUTES")
                .map(|v| {
                    v.parse()
                        .map_err(|_| "ACCESS_TOKEN_MINUTES must be an integer")
                })
                .transpose()?
                .unwrap_or(30),
            refresh_token_days: get("REFRESH_TOKEN_DAYS")
                .map(|v| {
                    v.parse()
                        .map_err(|_| "REFRESH_TOKEN_DAYS must be an integer")
                })
                .transpose()?
                .unwrap_or(7),
            max_file_size_mb: get("MAX_FILE_SIZE_MB")
                .map(|v| v.parse().map_err(|_| "MAX_FILE_SIZE_MB must be an integer"))
                .transpose()?
                .unwrap_or(25),
            data_dir: PathBuf::from("./data"),
            backup_copy_dir: get("BACKUP_COPY_DIR").map(PathBuf::from),
            backup_retention_days: get("BACKUP_RETENTION_DAYS")
                .map(|v| v.parse().map_err(|_| "BACKUP_RETENTION_DAYS must be an integer"))
                .transpose()?
                .unwrap_or(30),
            run_scheduler: get("RUN_SCHEDULER").map(|v| parse_bool(&v)).transpose()?.unwrap_or(true),
            sync_port: get("SYNC_PORT")
                .map(|v| v.parse().map_err(|_| "SYNC_PORT must be a port number"))
                .transpose()?
                .unwrap_or(8766),
            sync_listen: get("SYNC_LISTEN").map(|v| parse_bool(&v)).transpose()?.unwrap_or(true),
            sync_advertise_urls: split_urls(get("SYNC_ADVERTISE_URLS")),
            sync_export_dir: get("SYNC_EXPORT_DIR").map(PathBuf::from),
            sync_interval_seconds: get("SYNC_INTERVAL_SECONDS")
                .map(|v| v.parse().map_err(|_| "SYNC_INTERVAL_SECONDS must be an integer"))
                .transpose()?
                .unwrap_or(300),
            sync_discovery_targets: split_urls(get("SYNC_DISCOVERY_TARGETS")),
            refill_alert_days: get("REFILL_ALERT_DAYS")
                .map(|v| v.parse().map_err(|_| "REFILL_ALERT_DAYS must be an integer"))
                .transpose()?
                .unwrap_or(5),
            rate_limit_auth: get("RATE_LIMIT_AUTH")
                .map(|v| v.parse().map_err(|_| "RATE_LIMIT_AUTH must be an integer"))
                .transpose()?
                .unwrap_or(10),
            rate_limit_window_seconds: get("RATE_LIMIT_WINDOW_SECONDS")
                .map(|v| {
                    v.parse()
                        .map_err(|_| "RATE_LIMIT_WINDOW_SECONDS must be an integer")
                })
                .transpose()?
                .unwrap_or(60),
        };
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.is_production() && (self.secret_key.is_empty() || self.encryption_key.is_empty()) {
            return Err("Production requires SECRET_KEY and ENCRYPTION_KEY to be set.".into());
        }
        if self.secret_key.is_empty() {
            return Err("SECRET_KEY is required to sign sessions.".into());
        }
        Ok(())
    }
}

/// Pydantic's lax bool parsing.
pub fn parse_bool(v: &str) -> Result<bool, String> {
    match v.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "t" | "yes" | "y" | "on" => Ok(true),
        "0" | "false" | "f" | "no" | "n" | "off" => Ok(false),
        other => Err(format!("not a boolean: {other:?}")),
    }
}

fn sqlite_path(url: &str) -> Result<PathBuf, String> {
    for prefix in ["sqlite+aiosqlite:///", "sqlite:///"] {
        if let Some(rest) = url.strip_prefix(prefix) {
            return Ok(PathBuf::from(rest));
        }
    }
    Err(format!(
        "only sqlite DATABASE_URLs are supported, got {url:?}"
    ))
}

/// Comma-separated base URLs, trailing slashes dropped.
pub fn split_urls(raw: Option<String>) -> Vec<String> {
    raw.unwrap_or_default()
        .split(',')
        .map(|u| u.trim().trim_end_matches('/').to_string())
        .filter(|u| !u.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sqlite_urls() {
        assert_eq!(
            sqlite_path("sqlite+aiosqlite:////tmp/x.db").unwrap(),
            PathBuf::from("/tmp/x.db")
        );
        assert_eq!(
            sqlite_path("sqlite+aiosqlite:///./data/h.db").unwrap(),
            PathBuf::from("./data/h.db")
        );
        assert!(sqlite_path("postgresql://x").is_err());
    }

    #[test]
    fn bools_follow_pydantic() {
        assert_eq!(parse_bool("True"), Ok(true));
        assert_eq!(parse_bool("off"), Ok(false));
        assert!(parse_bool("maybe").is_err());
    }
}
