//! Standalone server: same env vars as the Python backend, plus
//! `HM_PORT` (default 8000) / `HM_HOST` (default 127.0.0.1). Used for
//! development and for the parity run of `backend/tests`.

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt().init();
    let cfg = match hm_server::Config::from_env() {
        Ok(c) => c,
        Err(e) => fail(&e),
    };
    let state = match hm_server::init(cfg).await {
        Ok(s) => s,
        Err(e) => fail(&e),
    };
    let host = std::env::var("HM_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = std::env::var("HM_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8000u16);
    let listener = match tokio::net::TcpListener::bind((host.as_str(), port)).await {
        Ok(l) => l,
        Err(e) => fail(&format!("bind {host}:{port}: {e}")),
    };
    tracing::info!("listening on http://{}", listener.local_addr().unwrap());
    let shutdown = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    if let Err(e) = hm_server::serve(state, listener, shutdown).await {
        fail(&e.to_string());
    }
}

fn fail(msg: &str) -> ! {
    eprintln!("error: {msg}");
    std::process::exit(1);
}
