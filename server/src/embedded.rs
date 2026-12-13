//! In-process server for app shells (the Android build of `desktop/`).
//!
//! Mirrors `backend/desktop_main.py`: the per-user data directory holds
//! `config.env` (generated SECRET_KEY / ENCRYPTION_KEY, owner-only) and
//! `data/` (health.db + attachments), so a data directory written by the
//! desktop app reads here unchanged and vice versa.

use std::collections::BTreeMap;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::mpsc;

use base64::Engine;
use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};

use crate::Config;
use crate::routes::spa::Frontend;

/// Read `config.env`, generating missing secrets (same formats as the
/// Python sidecar: token_urlsafe(48) and a Fernet key).
pub fn ensure_secrets(
    config_path: &Path,
    has_data: bool,
) -> Result<BTreeMap<String, String>, String> {
    let mut values = BTreeMap::new();
    if let Ok(text) = std::fs::read_to_string(config_path) {
        for line in text.lines().map(str::trim) {
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some((k, v)) = line.split_once('=') {
                values.insert(k.trim().to_string(), v.trim().to_string());
            }
        }
    }
    let mut changed = false;
    if values.get("SECRET_KEY").is_none_or(|v| v.is_empty()) {
        let mut b = [0u8; 48];
        rand::fill(&mut b);
        values.insert("SECRET_KEY".into(), URL_SAFE_NO_PAD.encode(b));
        changed = true;
    }
    if values.get("ENCRYPTION_KEY").is_none_or(|v| v.is_empty()) {
        if has_data {
            tracing::warn!(
                "{} has no ENCRYPTION_KEY but data/health.db exists; generating a new key. \
                 If the data was encrypted with a previous key the app will refuse to start \
                 until the original config.env is restored.",
                config_path.display()
            );
        }
        let mut b = [0u8; 32];
        rand::fill(&mut b);
        values.insert("ENCRYPTION_KEY".into(), URL_SAFE.encode(b));
        changed = true;
    }
    if changed {
        let mut out = String::from("# Generated — do not commit.\n");
        out += &format!(
            "SECRET_KEY={}\nENCRYPTION_KEY={}\n",
            values["SECRET_KEY"], values["ENCRYPTION_KEY"]
        );
        for (k, v) in &values {
            if !matches!(
                k.as_str(),
                "SECRET_KEY" | "ENCRYPTION_KEY" | "HEALTH_CHECK_SECRET"
            ) {
                out += &format!("{k}={v}\n");
            }
        }
        write_private(config_path, out.as_bytes())
            .map_err(|e| format!("write {}: {e}", config_path.display()))?;
    }
    Ok(values)
}

fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::write(path, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

/// Build the config for a shell-owned data directory.
pub fn config_for(data_dir: &Path) -> Result<Config, String> {
    let data = data_dir.join("data");
    std::fs::create_dir_all(&data).map_err(|e| format!("create {}: {e}", data.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for dir in [data_dir, data.as_path()] {
            let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        }
    }
    let db = data.join("health.db");
    let has_data = std::fs::metadata(&db).map(|m| m.len() > 0).unwrap_or(false);
    let env = ensure_secrets(&data_dir.join("config.env"), has_data)?;
    let opt = |k: &str| env.get(k).filter(|v| !v.is_empty()).cloned();
    let cfg = Config {
        // Not production: the auth cookies must work over plain http://127.0.0.1.
        app_env: "desktop".into(),
        secret_key: opt("SECRET_KEY").unwrap_or_default(),
        encryption_key: opt("ENCRYPTION_KEY").unwrap_or_default(),
        database_path: db,
        allow_registration: opt("ALLOW_REGISTRATION")
            .map(|v| crate::config::parse_bool(&v))
            .transpose()?,
        storage_path: data.join("attachments"),
        frontend: default_frontend(),
        access_token_minutes: 30,
        refresh_token_days: 7,
        max_file_size_mb: 25,
        rate_limit_auth: 10,
        rate_limit_window_seconds: 60,
        refill_alert_days: 5,
        data_dir: data.clone(),
        backup_copy_dir: None,
        backup_retention_days: 30,
        run_scheduler: true,
        sync_port: opt("SYNC_PORT").and_then(|v| v.parse().ok()).unwrap_or(8766),
        sync_listen: true,
        sync_advertise_urls: crate::config::split_urls(opt("SYNC_ADVERTISE_URLS")),
        sync_export_dir: opt("SYNC_EXPORT_DIR").map(PathBuf::from),
        sync_interval_seconds: opt("SYNC_INTERVAL_SECONDS").and_then(|v| v.parse().ok()).unwrap_or(300),
        sync_discovery_targets: crate::config::split_urls(opt("SYNC_DISCOVERY_TARGETS")),
    };
    cfg.validate()?;
    Ok(cfg)
}

fn default_frontend() -> Option<Frontend> {
    #[cfg(feature = "embed-frontend")]
    return Some(Frontend::Embedded);
    #[cfg(not(feature = "embed-frontend"))]
    None
}

/// A running in-process server; dropping it does not stop it — call
/// [`Handle::stop`] (the shell does on exit).
pub struct Handle {
    pub port: u16,
    shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Handle {
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/", self.port)
    }

    /// Graceful stop: finish in-flight requests, close the pool (WAL checkpoint).
    pub fn stop(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Start serving `data_dir` on 127.0.0.1:`port` (0 = any free port).
/// Returns once the database is open and the server is accepting, or with
/// the startup error (wrong key, unknown schema revision, …).
pub fn start(data_dir: PathBuf, port: u16) -> Result<Handle, String> {
    let cfg = config_for(&data_dir)?;
    let listener = TcpListener::bind(("127.0.0.1", port))
        .or_else(|_| TcpListener::bind(("127.0.0.1", 0)))
        .map_err(|e| format!("bind 127.0.0.1: {e}"))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let thread = std::thread::Builder::new()
        .name("hm-server".into())
        .spawn(move || {
            let rt = match tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
            {
                Ok(rt) => rt,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("tokio runtime: {e}")));
                    return;
                }
            };
            rt.block_on(async move {
                let state = match crate::init(cfg).await {
                    Ok(s) => s,
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };
                let listener = match tokio::net::TcpListener::from_std(listener) {
                    Ok(l) => l,
                    Err(e) => {
                        let _ = ready_tx.send(Err(e.to_string()));
                        return;
                    }
                };
                let _ = ready_tx.send(Ok(()));
                if let Err(e) = crate::serve(state, listener, async {
                    let _ = stop_rx.await;
                })
                .await
                {
                    tracing::error!("server stopped: {e}");
                }
            });
        })
        .map_err(|e| e.to_string())?;
    match ready_rx.recv() {
        Ok(Ok(())) => Ok(Handle {
            port,
            shutdown: Some(stop_tx),
            thread: Some(thread),
        }),
        Ok(Err(e)) => {
            let _ = thread.join();
            Err(e)
        }
        Err(_) => Err("server thread exited during startup".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secrets_are_generated_once_and_kept() {
        let dir = std::env::temp_dir().join(format!("hm-emb-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.env");
        std::fs::write(&path, "BACKUP_COPY_DIR=/mnt/usb\n").unwrap();
        let first = ensure_secrets(&path, false).unwrap();
        let second = ensure_secrets(&path, false).unwrap();
        assert_eq!(first, second);
        assert_eq!(first["BACKUP_COPY_DIR"], "/mnt/usb");
        assert_eq!(first["ENCRYPTION_KEY"].len(), 44);
        assert!(crate::crypto::Cipher::new(&first["ENCRYPTION_KEY"], &first["SECRET_KEY"]).is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn starts_serves_and_stops() {
        let dir = std::env::temp_dir().join(format!("hm-emb-{}", uuid::Uuid::new_v4().simple()));
        let mut h = start(dir.clone(), 0).unwrap();
        let mut s = std::net::TcpStream::connect(("127.0.0.1", h.port)).unwrap();
        use std::io::{Read, Write};
        s.write_all(b"GET /api/v1/health/ready HTTP/1.0\r\nHost: x\r\n\r\n")
            .unwrap();
        let mut buf = String::new();
        s.read_to_string(&mut buf).unwrap();
        assert!(
            buf.starts_with("HTTP/1.0 200") || buf.starts_with("HTTP/1.1 200"),
            "{buf}"
        );
        h.stop();
        assert!(dir.join("data/health.db").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
