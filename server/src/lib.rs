//! Embedded Rust backend for Family Health Manager.
//!
//! Serves the same `/api/v1` contract as the Python backend in `backend/`
//! (pinned in docs/PLAN.md) over a SQLite database in the same on-disk
//! format, so it can run inside the Android app where Python can't, and
//! the unchanged React frontend talks to it over a local port.
//!
//! Endpoints are ported router by router; `backend/tests` doubles as the
//! parity suite (`HM_TEST_BASE_URL`, see server/README.md).

pub mod auth;
pub mod backup;
pub mod config;
pub mod crypto;
pub mod db;
pub mod embedded;
pub mod error;
pub mod jobs;
pub mod lab_trends;
pub mod model;
pub mod pyjson;
pub mod ratelimit;
pub mod routes;
pub mod storage;
pub mod sync;
pub mod sync_discovery;
pub mod sync_pairing;
pub mod tls;
pub mod validate;

use std::sync::Arc;

use axum::Router;
use axum::http::{HeaderName, HeaderValue};
use sqlx::SqlitePool;
use tower_http::set_header::SetResponseHeaderLayer;

pub use config::Config;

pub struct AppState {
    pub cfg: Config,
    pub pool: SqlitePool,
    pub cipher: crypto::Cipher,
    /// Verified against for unknown usernames so timing can't enumerate them.
    pub dummy_hash: String,
    /// Per-username login attempts, across all client addresses.
    pub login_limiter: ratelimit::SlidingWindow,
    /// The LAN sync listener while Wi-Fi sync is on (`sync.rs`).
    pub sync_listener: tokio::sync::Mutex<sync::Listener>,
    /// "Add a device" mode and the pairing in progress.
    pub pairing: std::sync::Mutex<sync_pairing::Pairing>,
    /// One network sync at a time (button, timer and pairing share it).
    pub sync_lock: tokio::sync::Mutex<()>,
}

pub type SharedState = Arc<AppState>;

/// Open the database, create/verify its schema and key, build the state.
pub async fn init(cfg: Config) -> Result<SharedState, String> {
    tls::install();
    cfg.validate()?;
    let cipher = crypto::Cipher::new(&cfg.encryption_key, &cfg.secret_key)?;
    // A queued restore swaps the DB file, so it runs before anything opens it.
    backup::apply_pending_restore(&cfg, &cipher).await;
    let pool = db::open(&cfg.database_path).await?;
    db::init_schema(&pool).await?;
    db::verify_encryption_key(&pool, &cipher).await?;
    std::fs::create_dir_all(&cfg.storage_path)
        .map_err(|e| format!("create {}: {e}", cfg.storage_path.display()))?;
    let dummy_hash = tokio::task::spawn_blocking(|| {
        crypto::hash_password(&uuid::Uuid::new_v4().simple().to_string())
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(Arc::new(AppState {
        pool,
        cipher,
        login_limiter: ratelimit::SlidingWindow::new(
            cfg.rate_limit_auth,
            std::time::Duration::from_secs(cfg.rate_limit_window_seconds),
        ),
        cfg,
        dummy_hash,
        sync_listener: Default::default(),
        pairing: Default::default(),
        sync_lock: Default::default(),
    }))
}

/// `'wasm-unsafe-eval'` lets on-device OCR (tesseract.js) compile WASM; it
/// allows WebAssembly only, not eval() of JavaScript. Mirrors middleware.py.
const CSP: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; \
font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; \
base-uri 'self'; form-action 'self'";

pub fn router(state: SharedState) -> Router {
    let mut app = Router::new()
        .nest("/api/v1", routes::api())
        .with_state(state.clone());
    if let Some(frontend) = &state.cfg.frontend {
        app = app.fallback_service(routes::spa::service(frontend));
    }
    let header = |name: &'static str, value: &'static str| {
        SetResponseHeaderLayer::if_not_present(
            HeaderName::from_static(name),
            HeaderValue::from_static(value),
        )
    };
    // General API payload cap (MAX_REQUEST_SIZE_MB); uploads raise it per route.
    app.layer(axum::extract::DefaultBodyLimit::max(50 * 1024 * 1024))
        .layer(header("content-security-policy", CSP))
        .layer(header("x-content-type-options", "nosniff"))
        .layer(header("referrer-policy", "strict-origin-when-cross-origin"))
        .layer(header("x-frame-options", "SAMEORIGIN"))
}

/// Serve on an already-bound listener until `shutdown` resolves.
pub async fn serve(
    state: SharedState,
    listener: tokio::net::TcpListener,
    shutdown: impl std::future::Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let pool = state.pool.clone();
    let jobs = state.cfg.run_scheduler.then(|| tokio::spawn(jobs::scheduler(state.clone())));
    if let Ok(mut conn) = state.pool.acquire().await
        && sync::lan_enabled(&mut conn).await.unwrap_or(false)
    {
        drop(conn);
        sync::start_listener(&state).await;
    }
    let result = axum::serve(listener, router(state.clone()))
        .with_graceful_shutdown(shutdown)
        .await;
    sync::stop_listener(&state).await;
    if let Some(jobs) = jobs {
        jobs.abort();
    }
    pool.close().await; // checkpoint WAL on the way out
    result
}
