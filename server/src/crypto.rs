//! Encryption at rest, password hashing and JWTs — byte-compatible with
//! `backend/app/core/{encryption,security}.py`, so a database written by
//! one server reads (and logs in) on the other.

use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};

/// Same static salt as the Python fallback derivation.
const DERIVED_SALT: &[u8] = b"health-manager-v2-encryption-salt-v1";
const DERIVED_ITERATIONS: u32 = 480_000;

pub const JWT_ISSUER: &str = "health-manager";
pub const JWT_AUDIENCE: &str = "health-manager-web";

/// Fernet keys in decryption order: ENCRYPTION_KEY first, then the
/// SECRET_KEY-derived fallback (what development installs encrypt with).
pub struct Cipher {
    keys: Vec<fernet::Fernet>,
}

impl Cipher {
    pub fn new(encryption_key: &str, secret_key: &str) -> Result<Self, String> {
        let mut keys = Vec::new();
        if !encryption_key.is_empty() {
            keys.push(
                fernet::Fernet::new(encryption_key)
                    .ok_or("ENCRYPTION_KEY is not a valid Fernet key (44-char urlsafe base64)")?,
            );
        }
        if !secret_key.is_empty() {
            let mut derived = [0u8; 32];
            pbkdf2::pbkdf2_hmac::<Sha256>(
                secret_key.as_bytes(),
                DERIVED_SALT,
                DERIVED_ITERATIONS,
                &mut derived,
            );
            keys.push(fernet::Fernet::new(&URL_SAFE.encode(derived)).expect("32-byte key"));
        }
        if keys.is_empty() {
            return Err("Set SECRET_KEY (and optionally ENCRYPTION_KEY) first.".into());
        }
        Ok(Cipher { keys })
    }

    /// Encrypt a column value; None/"" pass through like the Python type.
    pub fn encrypt_opt(&self, plaintext: Option<&str>) -> Option<String> {
        match plaintext {
            None => None,
            Some("") => Some(String::new()),
            Some(p) => Some(self.keys[0].encrypt(p.as_bytes())),
        }
    }

    /// Decrypt a column value; anything no key opens reads through as
    /// legacy plaintext.
    pub fn decrypt_opt(&self, ciphertext: Option<String>) -> Option<String> {
        let c = ciphertext?;
        if c.is_empty() {
            return Some(c);
        }
        for key in &self.keys {
            if let Ok(bytes) = key.decrypt(&c) {
                return Some(String::from_utf8_lossy(&bytes).into_owned());
            }
        }
        Some(c)
    }

    pub fn is_decryptable(&self, token: &str) -> bool {
        self.keys.iter().any(|k| k.decrypt(token).is_ok())
    }

    pub fn encrypt_bytes(&self, data: &[u8]) -> Vec<u8> {
        self.keys[0].encrypt(data).into_bytes()
    }

    pub fn decrypt_bytes(&self, data: &[u8]) -> Option<Vec<u8>> {
        let token = std::str::from_utf8(data).ok()?;
        self.keys.iter().find_map(|k| k.decrypt(token).ok())
    }
}

/// passlib's argon2 defaults (argon2id, m=64 MiB, t=3, p=4, 32-byte hash).
fn argon2() -> Argon2<'static> {
    let params = Params::new(65536, 3, 4, Some(32)).expect("valid argon2 params");
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
}

pub fn hash_password(password: &str) -> String {
    let mut salt_bytes = [0u8; 16];
    rand::fill(&mut salt_bytes);
    argon2()
        .hash_password_with_salt(password.as_bytes(), &salt_bytes)
        .expect("argon2 hashing")
        .to_string()
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .map(|parsed| {
            argon2()
                .verify_password(password.as_bytes(), &parsed)
                .is_ok()
        })
        .unwrap_or(false)
}

/// SHA-256 hex of a refresh-token value (only the hash is stored).
pub fn hash_refresh(value: &str) -> String {
    hex(&Sha256::digest(value.as_bytes()))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn uuid_hex() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

type HmacSha256 = Hmac<Sha256>;

/// HS256 access token with PyJWT's claim set and encoding.
pub fn create_access_token(secret: &str, user_id: &str, minutes: i64) -> String {
    let now = chrono::Utc::now().timestamp();
    let header = r#"{"alg":"HS256","typ":"JWT"}"#;
    let claims = serde_json::json!({
        "sub": user_id,
        "jti": uuid_hex(),
        "type": "access",
        "iss": JWT_ISSUER,
        "aud": JWT_AUDIENCE,
        "iat": now,
        "exp": now + minutes * 60,
    });
    let signing_input = format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(header),
        URL_SAFE_NO_PAD.encode(claims.to_string())
    );
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).expect("hmac accepts any key");
    mac.update(signing_input.as_bytes());
    let sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    format!("{signing_input}.{sig}")
}

/// Verify signature, issuer, audience and expiry; return the claims.
pub fn decode_access_token(secret: &str, token: &str) -> Option<serde_json::Value> {
    let mut parts = token.split('.');
    let (h, p, s) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    let header: serde_json::Value =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(h).ok()?).ok()?;
    if header.get("alg")?.as_str()? != "HS256" {
        return None;
    }
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).ok()?;
    mac.update(format!("{h}.{p}").as_bytes());
    mac.verify_slice(&URL_SAFE_NO_PAD.decode(s).ok()?).ok()?;
    let claims: serde_json::Value =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(p).ok()?).ok()?;
    let now = chrono::Utc::now().timestamp();
    if claims.get("exp")?.as_i64()? <= now {
        return None;
    }
    if claims.get("iss")?.as_str()? != JWT_ISSUER {
        return None;
    }
    let aud_ok = match claims.get("aud")? {
        serde_json::Value::String(a) => a == JWT_AUDIENCE,
        serde_json::Value::Array(a) => a.iter().any(|v| v.as_str() == Some(JWT_AUDIENCE)),
        _ => false,
    };
    aud_ok.then_some(claims)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fernet_roundtrip_and_legacy_plaintext() {
        // Generated, not hardcoded: secret scanners flag literal Fernet keys.
        let key = fernet::Fernet::generate_key();
        let c = Cipher::new(&key, "secret").unwrap();
        let token = c.encrypt_opt(Some("0123")).unwrap();
        assert!(token.starts_with("gAAAAA"));
        assert_eq!(c.decrypt_opt(Some(token)).as_deref(), Some("0123"));
        assert_eq!(
            c.decrypt_opt(Some("plain".into())).as_deref(),
            Some("plain")
        );
        assert_eq!(c.encrypt_opt(Some("")).as_deref(), Some(""));
        assert_eq!(c.encrypt_opt(None), None);
    }

    #[test]
    fn derived_key_decrypts_without_encryption_key() {
        // Written with only SECRET_KEY set, read back after ENCRYPTION_KEY is added.
        let dev = Cipher::new("", "dev-secret").unwrap();
        let token = dev.encrypt_opt(Some("x")).unwrap();
        let later = Cipher::new(&fernet::Fernet::generate_key(), "dev-secret").unwrap();
        assert_eq!(later.decrypt_opt(Some(token)).as_deref(), Some("x"));
    }

    #[test]
    fn verifies_a_passlib_hash() {
        // Produced by passlib's CryptContext(schemes=["argon2"]) for "Password1!".
        let h = "$argon2id$v=19$m=65536,t=3,p=4$de4dA6DUOoewds7ZG+Pcew$fYeDtQ18WABpJyfEudYfDH1q/+nnIP9R1ZwzktCUCn8";
        assert!(verify_password("Password1!", h));
        assert!(!verify_password("password1!", h));
        assert!(!verify_password("x", "not-a-hash"));
    }

    #[test]
    fn hash_uses_passlib_parameters() {
        let h = hash_password("Password1!");
        assert!(h.starts_with("$argon2id$v=19$m=65536,t=3,p=4$"), "{h}");
        assert!(verify_password("Password1!", &h));
    }

    #[test]
    fn jwt_roundtrip_and_tamper() {
        let t = create_access_token("k", "user-1", 30);
        let claims = decode_access_token("k", &t).unwrap();
        assert_eq!(claims["sub"], "user-1");
        assert_eq!(claims["type"], "access");
        assert!(decode_access_token("other", &t).is_none());
        assert!(decode_access_token("k", &format!("{t}x")).is_none());
        assert!(decode_access_token("k", &create_access_token("k", "u", -1)).is_none());
    }

    #[test]
    fn refresh_hash_is_sha256_hex() {
        assert_eq!(
            hash_refresh("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
