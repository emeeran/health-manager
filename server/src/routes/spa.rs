//! Same-origin SPA serving (port of `main._mount_spa`): hashed assets get
//! long caching, unknown paths fall back to index.html for deep links, and
//! API-looking paths 404 instead of returning the app shell.

use std::path::{Path, PathBuf};

use axum::body::Body;
use axum::http::{HeaderValue, Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{MethodRouter, get};
use serde_json::json;

/// Where the built SPA comes from.
#[derive(Clone, Debug)]
pub enum Frontend {
    Dir(PathBuf),
    /// `../frontend/dist`, compiled in (feature `embed-frontend`).
    #[cfg(feature = "embed-frontend")]
    Embedded,
}

#[cfg(feature = "embed-frontend")]
#[derive(rust_embed::RustEmbed)]
#[folder = "../frontend/dist"]
struct Dist;

impl Frontend {
    async fn read(&self, rel: &str) -> Option<Vec<u8>> {
        match self {
            Frontend::Dir(dir) => tokio::fs::read(dir.join(rel)).await.ok(),
            #[cfg(feature = "embed-frontend")]
            Frontend::Embedded => Dist::get(rel).map(|f| f.data.into_owned()),
        }
    }
}

pub fn service(frontend: &Frontend) -> MethodRouter {
    let frontend = frontend.clone();
    get(move |req: Request<Body>| {
        let frontend = frontend.clone();
        async move { serve(&frontend, req.uri().path()).await }
    })
}

async fn serve(dist: &Frontend, path: &str) -> Response {
    let rel = path.trim_start_matches('/');
    if rel.starts_with("api/")
        || rel.starts_with("health")
        || rel.starts_with("docs")
        || rel == "openapi.json"
    {
        return (
            StatusCode::NOT_FOUND,
            axum::Json(json!({ "detail": "Not Found" })),
        )
            .into_response();
    }
    // Traversal guard: only plain path segments may reach the filesystem.
    let safe = !rel.is_empty()
        && rel
            .split('/')
            .all(|s| !s.is_empty() && s != "." && s != "..");
    if safe
        && let Some(bytes) = dist.read(rel).await {
            return file_response(Path::new(rel), bytes, "public, max-age=31536000, immutable");
        }
    match dist.read("index.html").await {
        Some(bytes) => file_response(Path::new("index.html"), bytes, "no-cache"),
        None => (
            StatusCode::NOT_FOUND,
            axum::Json(json!({ "detail": "Frontend not built" })),
        )
            .into_response(),
    }
}

fn file_response(path: &Path, bytes: Vec<u8>, cache: &'static str) -> Response {
    let mut resp = Response::new(Body::from(bytes));
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime(path)));
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    resp
}

fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}
