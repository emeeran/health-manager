//! TLS for outgoing HTTPS (the optional scan-AI cloud providers).
//!
//! reqwest is built with `rustls-no-provider`, so every client in the
//! process needs a rustls crypto provider: `install()` makes ring the
//! process default (sync's plain-HTTP clients need one too, even though
//! they never use TLS). ring is plain C/asm that cross-compiles for
//! Android with the NDK already used for SQLite; aws-lc-rs would need
//! cmake there. Roots are the bundled Mozilla set, so certificate checks
//! behave the same on Android (where the platform verifier needs the JVM)
//! as on the desktop.

use std::sync::{Arc, Once};

#[allow(deprecated)] // ring has no post-quantum key exchange; fine here.
fn provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::ring::default_provider()
}

/// Make ring the process-wide rustls provider (idempotent).
pub fn install() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        // Err only when another provider is already installed: keep it.
        let _ = provider().install_default();
    });
}

/// Client config for HTTPS to public services.
pub fn client_config() -> rustls::ClientConfig {
    let roots = rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
    rustls::ClientConfig::builder_with_provider(Arc::new(provider()))
        .with_safe_default_protocol_versions()
        .expect("rustls protocol versions")
        .with_root_certificates(roots)
        .with_no_client_auth()
}
