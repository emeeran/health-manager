//! Device sync API for the app (port of `app/routers/sync.py`): status,
//! pairing, peers, network sync and sync files. Device-to-device endpoints
//! are on the LAN listener (`crate::sync`).

use axum::extract::{DefaultBodyLimit, Multipart, Path, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde_json::{Value, json};

use crate::SharedState;
use crate::auth::{Household, User, household_membership};
use crate::error::{ApiError, ApiResult};
use crate::sync::{self, Peer, SyncFail};
use crate::validate::{Fields, JsonBody, Str, boolean, string};

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/status", get(status))
        .route("/settings", put(put_settings))
        .route("/pairing", post(create_pairing))
        .route("/peers", post(add_peer))
        .route("/peers/{peer_id}", delete(remove_peer))
        .route("/peers/{peer_id}/sync", post(sync_now))
        .route("/peers/{peer_id}/file", get(download_file))
        .route("/peers/{peer_id}/export", post(save_file))
        .route(
            "/import",
            post(import_file).layer(DefaultBodyLimit::max(500 * 1024 * 1024)),
        )
}

fn err400(e: SyncFail) -> ApiError {
    e.into_api(StatusCode::BAD_REQUEST)
}

async fn admin(state: &SharedState, user: &User) -> ApiResult<Household> {
    let hh = household_membership(state, user).await?;
    if hh.role != "admin" {
        return Err(ApiError::forbidden("Household admin role required"));
    }
    Ok(hh)
}

async fn status_json(state: &SharedState, household: &str) -> ApiResult<Value> {
    let mut conn = state.pool.acquire().await?;
    let listening = sync::listening(state).await;
    let peers: Vec<Value> = sync::peers(&mut conn, &state.cipher)
        .await
        .map_err(err400)?
        .iter()
        .filter(|p| p.household_id == household)
        .map(Peer::json)
        .collect();
    Ok(json!({
        "device_id": sync::device_id(&mut conn).await.map_err(err400)?,
        "device_name": sync::device_name(&mut conn).await.map_err(err400)?,
        "lan_enabled": sync::lan_enabled(&mut conn).await.map_err(err400)?,
        "listening": listening,
        "listen_error": sync::listen_error(state).await,
        "port": state.cfg.sync_port,
        "urls": if listening { sync::listener_urls(state) } else { Vec::new() },
        "peers": peers,
    }))
}

async fn status(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hh = household_membership(&state, &user).await?;
    Ok(Json(status_json(&state, &hh.id).await?))
}

async fn set_lan(state: &SharedState, on: bool) -> ApiResult<()> {
    let mut conn = state.pool.acquire().await?;
    sync::set_meta(&mut conn, "lan_enabled", if on { "1" } else { "0" }).await.map_err(err400)?;
    drop(conn);
    if on {
        sync::start_listener(state).await;
    } else {
        sync::stop_listener(state).await;
    }
    Ok(())
}

async fn put_settings(State(state): State<SharedState>, user: User, JsonBody(body): JsonBody) -> ApiResult<Json<Value>> {
    let mut f = Fields::new(&body);
    let name = f.opt("device_name", string(Str::range(1, 100)));
    let lan = f.opt("lan_enabled", boolean);
    f.finish()?;
    let hh = admin(&state, &user).await?;
    if let Some(name) = name {
        let name = name.trim();
        let name = if name.is_empty() { sync::default_device_name() } else { name.to_string() };
        let mut conn = state.pool.acquire().await?;
        sync::set_meta(&mut conn, "device_name", &name).await.map_err(err400)?;
    }
    if let Some(on) = lan {
        set_lan(&state, on).await?;
    }
    Ok(Json(status_json(&state, &hh.id).await?))
}

async fn create_pairing(State(state): State<SharedState>, user: User) -> ApiResult<(StatusCode, Json<Value>)> {
    let hh = admin(&state, &user).await?;
    let key = sync::new_sync_key();
    let peer = Peer::new(&hh.id, None, "New device", &key);
    let mut conn = state.pool.acquire().await?;
    peer.save(&mut conn, &state.cipher).await.map_err(err400)?;
    let (me, name) = (
        sync::device_id(&mut conn).await.map_err(err400)?,
        sync::device_name(&mut conn).await.map_err(err400)?,
    );
    drop(conn);
    set_lan(&state, true).await?;
    let urls = if sync::listening(&state).await { sync::listener_urls(&state) } else { Vec::new() };
    let code = sync::make_code(&me, &name, &key, &urls);
    Ok((StatusCode::CREATED, Json(json!({"peer": peer.json(), "code": code, "urls": urls}))))
}

async fn add_peer(
    State(state): State<SharedState>,
    user: User,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let mut f = Fields::new(&body);
    let code = f.req_str("code", Str::range(1, 4000));
    f.finish()?;
    let hh = admin(&state, &user).await?;
    let data = sync::parse_code(&code).map_err(err400)?;
    let mut conn = state.pool.acquire().await?;
    if data.device_id == sync::device_id(&mut conn).await.map_err(err400)? {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "That is this device's own pairing code"));
    }
    let mut peer = match sync::peer_by_device(&mut conn, &state.cipher, &data.device_id).await.map_err(err400)? {
        Some(p) if p.household_id != hh.id => {
            return Err(ApiError::conflict("That device is paired with another household here"));
        }
        Some(p) => p,
        None => Peer::new(&hh.id, Some(data.device_id.clone()), &data.name, &data.key),
    };
    peer.name = data.name;
    peer.key = data.key;
    peer.urls = data.urls;
    peer.sent_ack = None; // new key: start over (merging is idempotent)
    peer.recv_mark = None;
    peer.save(&mut conn, &state.cipher).await.map_err(err400)?;
    drop(conn);
    // Pairing opts into Wi-Fi sync on this side too.
    set_lan(&state, true).await?;
    let reachable = sync::hello(&state, &mut peer).await.map_err(err400)?;
    let mut conn = state.pool.acquire().await?;
    peer.save(&mut conn, &state.cipher).await.map_err(err400)?;
    Ok((StatusCode::CREATED, Json(json!({"peer": peer.json(), "reachable": reachable}))))
}

async fn household_peer(state: &SharedState, hh: &Household, peer_id: &str) -> ApiResult<Peer> {
    let not_found = || ApiError::not_found("Device not found");
    let id = uuid::Uuid::parse_str(peer_id).map_err(|_| not_found())?.simple().to_string();
    let mut conn = state.pool.acquire().await?;
    sync::peer_by_id(&mut conn, &state.cipher, &id)
        .await
        .map_err(err400)?
        .filter(|p| p.household_id == hh.id)
        .ok_or_else(not_found)
}

async fn remove_peer(State(state): State<SharedState>, user: User, Path(peer_id): Path<String>) -> ApiResult<StatusCode> {
    let hh = admin(&state, &user).await?;
    let peer = household_peer(&state, &hh, &peer_id).await?;
    sqlx::query("DELETE FROM sync_peers WHERE id = ?").bind(&peer.id).execute(&state.pool).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn sync_now(State(state): State<SharedState>, user: User, Path(peer_id): Path<String>) -> ApiResult<Json<Value>> {
    let hh = admin(&state, &user).await?;
    let peer = household_peer(&state, &hh, &peer_id).await?;
    match sync::network_sync(&state, peer.clone()).await {
        Ok(out) => Ok(Json(out)),
        Err(SyncFail::User(msg)) => {
            sqlx::query("UPDATE sync_peers SET last_error = ? WHERE id = ?")
                .bind(&msg)
                .bind(&peer.id)
                .execute(&state.pool)
                .await?;
            Err(ApiError::new(StatusCode::BAD_GATEWAY, msg))
        }
        Err(SyncFail::Api(e)) => Err(e),
    }
}

async fn download_file(State(state): State<SharedState>, user: User, Path(peer_id): Path<String>) -> ApiResult<Response> {
    let hh = admin(&state, &user).await?;
    let peer = household_peer(&state, &hh, &peer_id).await?;
    let (data, _) = sync::write_sync_file(&state, &peer).await.map_err(err400)?;
    let mut conn = state.pool.acquire().await?;
    let name = sync::sync_file_name(&peer, &sync::device_name(&mut conn).await.map_err(err400)?);
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\"")),
        ],
        data,
    )
        .into_response())
}

/// Save the sync file in a folder on this device (the phone's webview
/// can't download): Download/HealthManager, else data/sync-exports.
async fn save_file(State(state): State<SharedState>, user: User, Path(peer_id): Path<String>) -> ApiResult<Json<Value>> {
    let hh = admin(&state, &user).await?;
    let peer = household_peer(&state, &hh, &peer_id).await?;
    let (path, counts) = sync::save_sync_file(&state, &peer).await.map_err(err400)?;
    let filename = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Json(json!({"path": path.to_string_lossy(), "filename": filename, "sent": counts})))
}

async fn import_file(State(state): State<SharedState>, user: User, mut multipart: Multipart) -> ApiResult<Json<Value>> {
    let bad = |e: axum::extract::multipart::MultipartError| {
        ApiError::new(StatusCode::BAD_REQUEST, format!("Invalid multipart body: {e}"))
    };
    let mut data = None;
    while let Some(field) = multipart.next_field().await.map_err(bad)? {
        if field.name() == Some("file") {
            data = Some(field.bytes().await.map_err(bad)?);
        }
    }
    let Some(data) = data else {
        return Err(ApiError::Validation(vec![crate::error::err_entry(
            "missing",
            &[json!("body"), json!("file")],
            "Field required",
            &Value::Null,
        )]));
    };
    let hh = admin(&state, &user).await?;
    let (peer, got) = sync::import_sync_file(&state, &hh.id, &data).await.map_err(err400)?;
    Ok(Json(json!({
        "peer": peer.json(),
        "received": {"rows": got.rows, "tombstones": got.tombstones, "blobs": got.blobs},
        "skipped": got.skipped,
    })))
}
