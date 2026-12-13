//! Pairing over the local network — port of
//! `backend/app/services/sync_pairing.py` (docs/SYNC.md, "Pairing").
//!
//! Both devices tap *Add a device*; one picks the other; they swap X25519
//! public keys and each derives the same sync key and a 6-digit number.
//! The person checks both screens match and confirms on each.

use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use hkdf::Hkdf;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};

pub const PAIRING_SECONDS: u64 = 300;
const INFO: &[u8] = b"hmsync-pair-v1";

#[derive(Clone, Debug)]
pub struct Session {
    /// "incoming" (they picked us) or "outgoing" (we picked them).
    pub direction: &'static str,
    pub device_id: String,
    pub name: String,
    pub urls: Vec<String>,
    pub key: String,
    pub code: String,
    expires: Instant,
}

impl Session {
    pub fn new(direction: &'static str, device_id: String, name: String, urls: Vec<String>, key: String, code: String) -> Self {
        Session {
            direction,
            device_id,
            name,
            urls,
            key,
            code,
            expires: Instant::now() + Duration::from_secs(PAIRING_SECONDS),
        }
    }

    pub fn json(&self) -> Value {
        json!({"direction": self.direction, "device_id": self.device_id, "name": self.name, "code": self.code})
    }
}

/// "Add a device" mode and the pairing in progress (in memory).
#[derive(Default)]
pub struct Pairing {
    until: Option<Instant>,
    session: Option<Session>,
}

impl Pairing {
    pub fn active(&self) -> bool {
        self.until.is_some_and(|u| Instant::now() < u)
    }

    pub fn remaining(&self) -> u64 {
        self.until
            .map(|u| u.saturating_duration_since(Instant::now()).as_secs_f64().round() as u64)
            .unwrap_or(0)
    }

    pub fn set_active(&mut self, on: bool) {
        self.until = on.then(|| Instant::now() + Duration::from_secs(PAIRING_SECONDS));
        if !on {
            self.session = None;
        }
    }

    pub fn session(&mut self) -> Option<Session> {
        if self.session.as_ref().is_some_and(|s| Instant::now() > s.expires) {
            self.session = None;
        }
        self.session.clone()
    }

    pub fn set_session(&mut self, s: Option<Session>) {
        self.session = s;
    }

    pub fn json(&mut self) -> Value {
        let session = self.session().map(|s| s.json());
        json!({"active": self.active(), "seconds_left": self.remaining(), "session": session})
    }
}

pub fn b64(data: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(data)
}

pub fn unb64(text: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text.trim_end_matches('=')).ok()
}

pub fn new_keypair() -> (StaticSecret, [u8; 32]) {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    let secret = StaticSecret::from(bytes);
    let public = PublicKey::from(&secret).to_bytes();
    (secret, public)
}

/// (Fernet sync key, 6-digit code). Must match `sync_pairing.derive` in
/// Python byte for byte; None for a degenerate (low-order) public key.
pub fn derive(
    secret: &StaticSecret,
    their_public: &[u8; 32],
    initiator: &str,
    responder: &str,
    initiator_pub: &[u8; 32],
    responder_pub: &[u8; 32],
) -> Option<(String, String)> {
    let shared = secret.diffie_hellman(&PublicKey::from(*their_public));
    if !shared.was_contributory() {
        return None;
    }
    let mut transcript = Vec::new();
    for part in [INFO, initiator.as_bytes(), responder.as_bytes()] {
        transcript.extend_from_slice(part);
        transcript.push(b'|');
    }
    transcript.extend_from_slice(initiator_pub);
    transcript.extend_from_slice(responder_pub);
    let salt = Sha256::digest(&transcript);
    let mut okm = [0u8; 36];
    Hkdf::<Sha256>::new(Some(&salt[..]), shared.as_bytes()).expand(INFO, &mut okm).ok()?;
    let key = URL_SAFE.encode(&okm[..32]);
    let n = u32::from_be_bytes([okm[32], okm[33], okm[34], okm[35]]) % 1_000_000;
    Some((key, format!("{n:06}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Same vector as `test_pairing_derivation_vector` in backend/tests.
    #[test]
    fn derivation_matches_python() {
        let a_bytes: [u8; 32] = std::array::from_fn(|i| i as u8);
        let b_bytes: [u8; 32] = std::array::from_fn(|i| (i + 32) as u8);
        let (a, b) = (StaticSecret::from(a_bytes), StaticSecret::from(b_bytes));
        let (pa, pb) = (PublicKey::from(&a).to_bytes(), PublicKey::from(&b).to_bytes());
        let (ia, ib) = ("a".repeat(32), "b".repeat(32));
        let (key, code) = derive(&a, &pb, &ia, &ib, &pa, &pb).unwrap();
        assert_eq!(derive(&b, &pa, &ia, &ib, &pa, &pb).unwrap(), (key.clone(), code.clone()));
        assert_eq!(code, "712204");
        assert_eq!(
            crate::crypto::hex(&Sha256::digest(key.as_bytes())),
            "da5b2043201412c7ba791b15bd8e4d996e98730c10a7255386a698d365f5805a"
        );
        assert!(fernet::Fernet::new(&key).is_some());
        assert!(derive(&a, &[0u8; 32], &ia, &ib, &pa, &pb).is_none());
    }

    #[test]
    fn mode_and_session_expiry() {
        let mut p = Pairing::default();
        assert!(!p.active());
        p.set_active(true);
        assert!(p.active() && p.remaining() > 290);
        p.set_session(Some(Session::new("incoming", "d".into(), "n".into(), vec![], "k".into(), "000001".into())));
        assert_eq!(p.json()["session"]["code"], "000001");
        p.set_active(false);
        assert!(p.session().is_none());
    }
}
