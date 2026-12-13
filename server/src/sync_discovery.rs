//! Finding sync devices on the local network — port of
//! `backend/app/services/sync_discovery.py` (docs/SYNC.md, "Discovery").

use std::collections::HashMap;
use std::time::Duration;

use serde_json::{Value, json};
use tokio::net::UdpSocket;

use crate::SharedState;

pub const MAGIC: &[u8] = b"hmsync-discover-v1";
const SEARCH: Duration = Duration::from_millis(1200);

fn targets(state: &SharedState) -> Vec<String> {
    if !state.cfg.sync_discovery_targets.is_empty() {
        return state.cfg.sync_discovery_targets.clone();
    }
    let port = state.cfg.sync_port;
    let mut out = vec![format!("255.255.255.255:{port}")];
    for ip in crate::sync::lan_addresses() {
        if let Some((net, _)) = ip.rsplit_once('.') {
            out.push(format!("{net}.255:{port}"));
        }
    }
    out.dedup();
    out
}

pub fn parse_answer(data: &[u8], ip: &str) -> Option<Value> {
    let msg: Value = serde_json::from_slice(data).ok()?;
    if msg.get("hmsync").and_then(Value::as_i64) != Some(1) {
        return None;
    }
    let device = msg.get("device_id").and_then(Value::as_str)?;
    if device.len() != 32 || !device.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) {
        return None;
    }
    let port = msg.get("port").and_then(Value::as_u64).filter(|p| (1..65536).contains(p))?;
    let name = msg.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or("Device");
    Some(json!({
        "device_id": device,
        "name": name.chars().take(100).collect::<String>(),
        "url": format!("http://{ip}:{port}"),
        "pairing": msg.get("pairing").and_then(Value::as_bool) == Some(true),
    }))
}

/// Devices with Wi-Fi sync on that answered, sorted by name.
pub async fn search(state: &SharedState, exclude: Option<&str>) -> Vec<Value> {
    let Ok(sock) = UdpSocket::bind("0.0.0.0:0").await else {
        return Vec::new();
    };
    let _ = sock.set_broadcast(true);
    for t in targets(state) {
        let _ = sock.send_to(MAGIC, &t).await;
    }
    let mut found: HashMap<String, Value> = HashMap::new();
    let deadline = tokio::time::Instant::now() + SEARCH;
    let mut buf = [0u8; 4096];
    while let Ok(Ok((n, from))) = tokio::time::timeout_at(deadline, sock.recv_from(&mut buf)).await {
        if let Some(answer) = parse_answer(&buf[..n], &from.ip().to_string()) {
            let id = answer["device_id"].as_str().unwrap_or_default().to_string();
            if Some(id.as_str()) != exclude {
                found.entry(id).or_insert(answer);
            }
        }
    }
    let mut out: Vec<Value> = found.into_values().collect();
    out.sort_by_key(|d| d["name"].as_str().unwrap_or_default().to_lowercase());
    out
}

/// Answer searches until the socket fails (the listener aborts the task).
pub async fn respond(state: SharedState, sock: UdpSocket) {
    let mut buf = [0u8; 512];
    loop {
        let Ok((n, from)) = sock.recv_from(&mut buf).await else { return };
        if buf[..n].trim_ascii() != MAGIC {
            continue;
        }
        let Ok(mut conn) = state.pool.acquire().await else { continue };
        let (Ok(id), Ok(name)) = (crate::sync::device_id(&mut conn).await, crate::sync::device_name(&mut conn).await)
        else {
            continue;
        };
        drop(conn);
        let pairing = state.pairing.lock().map(|p| p.active()).unwrap_or(false);
        let answer = json!({"hmsync": 1, "device_id": id, "name": name, "port": state.cfg.sync_port, "pairing": pairing});
        let _ = sock.send_to(answer.to_string().as_bytes(), from).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_answers() {
        let ok = br#"{"hmsync":1,"device_id":"0123456789abcdef0123456789abcdef","name":"Desk","port":8766,"pairing":true}"#;
        let v = parse_answer(ok, "192.168.1.5").unwrap();
        assert_eq!(v["url"], "http://192.168.1.5:8766");
        assert_eq!(v["pairing"], true);
        assert!(parse_answer(b"junk", "1.2.3.4").is_none());
        assert!(parse_answer(br#"{"hmsync":1,"device_id":"x","port":1}"#, "1.2.3.4").is_none());
    }
}
