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
        .route("/pairing-mode", post(pairing_mode))
        .route("/discover", get(discover))
        .route("/pair", post(pair))
        .route("/pair/confirm", post(confirm_pair))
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
        "auto_sync_seconds": state.cfg.sync_interval_seconds,
        "pairing": pairing_json(state),
    }))
}

fn pairing_json(state: &SharedState) -> Value {
    state.pairing.lock().map(|mut p| p.json()).unwrap_or(Value::Null)
}

fn set_pairing(state: &SharedState, on: bool) {
    if let Ok(mut p) = state.pairing.lock() {
        p.set_active(on);
    }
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
    match sync::sync_peer(&state, &peer.id).await {
        Ok(out) => Ok(Json(out)),
        Err(e) => Err(e.into_api(StatusCode::BAD_GATEWAY)),
    }
}

/// "Add a device": for five minutes this device can be found and picked
/// (turns Wi-Fi sync on). `on: false` cancels.
async fn pairing_mode(State(state): State<SharedState>, user: User, JsonBody(body): JsonBody) -> ApiResult<Json<Value>> {
    let mut f = Fields::new(&body);
    let on = f.req("on", boolean);
    f.finish()?;
    let hh = admin(&state, &user).await?;
    let on = on.expect("validated");
    set_pairing(&state, on);
    if on {
        set_lan(&state, true).await?;
    }
    Ok(Json(status_json(&state, &hh.id).await?))
}

/// Devices on this network with Wi-Fi sync on.
async fn discover(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    admin(&state, &user).await?;
    let mut conn = state.pool.acquire().await?;
    let me = sync::device_id(&mut conn).await.map_err(err400)?;
    let paired: Vec<String> = sync::peers(&mut conn, &state.cipher)
        .await
        .map_err(err400)?
        .into_iter()
        .filter_map(|p| p.device_id)
        .collect();
    drop(conn);
    let devices: Vec<Value> = crate::sync_discovery::search(&state, Some(&me))
        .await
        .into_iter()
        .map(|mut d| {
            let is_paired = d["device_id"].as_str().is_some_and(|id| paired.iter().any(|p| p == id));
            d["paired"] = json!(is_paired);
            d
        })
        .collect();
    Ok(Json(json!({"devices": devices})))
}

fn address_url(state: &SharedState, address: &str) -> Result<String, ApiError> {
    static ADDR: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"^(?:https?://)?([A-Za-z0-9.\-]+)(?::(\d{1,5}))?$").unwrap()
    });
    let text = address.trim().trim_end_matches('/');
    let c = ADDR.captures(text).ok_or_else(|| {
        ApiError::new(StatusCode::BAD_REQUEST, "Enter an address like 192.168.1.20 or 192.168.1.20:8766")
    })?;
    let port = c.get(2).map(|m| m.as_str().to_string()).unwrap_or_else(|| state.cfg.sync_port.to_string());
    Ok(format!("http://{}:{port}", &c[1]))
}

/// Pick a device (address from /discover, or typed): exchange keys and get
/// the 6-digit number both screens show.
async fn pair(State(state): State<SharedState>, user: User, JsonBody(body): JsonBody) -> ApiResult<Json<Value>> {
    let mut f = Fields::new(&body);
    let address = f.req_str("address", Str::range(1, 200));
    f.finish()?;
    let hh = admin(&state, &user).await?;
    let url = address_url(&state, &address)?;
    let bad = |m: String| ApiError::new(StatusCode::BAD_REQUEST, m);
    let mut conn = state.pool.acquire().await?;
    let me = sync::device_id(&mut conn).await.map_err(err400)?;
    let name = sync::device_name(&mut conn).await.map_err(err400)?;
    drop(conn);
    set_lan(&state, true).await?;
    set_pairing(&state, true);
    let (secret, mine) = crate::sync_pairing::new_keypair();
    let mine_urls = if sync::listening(&state).await { sync::listener_urls(&state) } else { Vec::new() };
    let payload = json!({"device_id": me, "name": name, "urls": mine_urls, "pub": crate::sync_pairing::b64(&mine)});
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .connect_timeout(std::time::Duration::from_secs(3))
        .build()
        .expect("http client");
    let resp = http
        .post(format!("{url}/sync/v1/pair"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(payload.to_string())
        .send()
        .await
        .map_err(|_| {
            bad(format!("Couldn't reach {url}. Check the address, and that the app is open on the same Wi-Fi."))
        })?;
    let code = resp.status();
    let data: Value = resp.bytes().await.ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    if code != reqwest::StatusCode::OK {
        let detail = data.get("detail").and_then(Value::as_str).map(String::from);
        return Err(bad(detail.unwrap_or_else(|| format!("The other device refused ({})", code.as_u16()))));
    }
    let not_hm = || bad("That address isn't a Health Manager device".into());
    let their = data
        .get("device_id")
        .and_then(Value::as_str)
        .filter(|d| d.len() == 32 && d.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .ok_or_else(not_hm)?
        .to_string();
    let their_pub: [u8; 32] = data
        .get("pub")
        .and_then(Value::as_str)
        .and_then(crate::sync_pairing::unb64)
        .and_then(|b| b.try_into().ok())
        .ok_or_else(not_hm)?;
    let (key, number) =
        crate::sync_pairing::derive(&secret, &their_pub, &me, &their, &mine, &their_pub).ok_or_else(not_hm)?;
    let their_name = data.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or("Device");
    if let Ok(mut p) = state.pairing.lock() {
        p.set_session(Some(crate::sync_pairing::Session::new(
            "outgoing",
            their,
            their_name.chars().take(100).collect(),
            vec![url],
            key,
            number,
        )));
    }
    Ok(Json(status_json(&state, &hh.id).await?))
}

/// The numbers match: save the pairing, then sync once (it succeeds as soon
/// as both sides have confirmed).
async fn confirm_pair(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hh = admin(&state, &user).await?;
    let current = state.pairing.lock().ok().and_then(|mut p| p.session());
    let Some(current) = current else {
        return Err(ApiError::conflict("No pairing in progress — start again with Add a device"));
    };
    let mut conn = state.pool.acquire().await?;
    let mut peer = match sync::peer_by_device(&mut conn, &state.cipher, &current.device_id).await.map_err(err400)? {
        Some(p) if p.household_id != hh.id => {
            return Err(ApiError::conflict("That device is paired with another household here"));
        }
        Some(p) => p,
        None => Peer::new(&hh.id, Some(current.device_id.clone()), &current.name, &current.key),
    };
    peer.name = current.name.clone();
    peer.key = current.key.clone();
    if !current.urls.is_empty() {
        peer.urls = current.urls.clone();
    }
    peer.sent_ack = None; // new key: start over (merging is idempotent)
    peer.recv_mark = None;
    peer.last_error = None;
    peer.save(&mut conn, &state.cipher).await.map_err(err400)?;
    drop(conn);
    set_pairing(&state, false);
    // The other side may not have confirmed yet; it syncs when it does.
    let synced = sync::sync_peer(&state, &peer.id).await.ok();
    let mut conn = state.pool.acquire().await?;
    let peer = sync::peer_by_id(&mut conn, &state.cipher, &peer.id).await.map_err(err400)?.unwrap_or(peer);
    Ok(Json(json!({"peer": peer.json(), "synced": synced})))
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
