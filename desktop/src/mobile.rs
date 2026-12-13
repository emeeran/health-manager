//! Android shell: runs the Rust backend (hm-server) in-process on
//! 127.0.0.1 and points the webview at it. Data lives in the app's private
//! storage, laid out like the desktop data dir (config.env + data/).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::Manager;

struct AppState {
    server: Mutex<Option<hm_server::embedded::Handle>>,
    data_dir: PathBuf,
    /// Last startup error, shown by error.html.
    boot_error: Mutex<String>,
}

/// Same origin across launches keeps the SPA's localStorage and service
/// worker scope (both are per host:port).
fn stable_port(data_dir: &Path) -> u16 {
    std::fs::read_to_string(data_dir.join("backend.port"))
        .ok()
        .and_then(|t| t.trim().parse().ok())
        .unwrap_or(0)
}

fn boot(app: &tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    if let Some(mut old) = state.server.lock().unwrap().take() {
        old.stop();
    }
    let data_dir = state.data_dir.clone();
    let handle = hm_server::embedded::start(data_dir.clone(), stable_port(&data_dir))?;
    std::fs::write(data_dir.join("backend.port"), handle.port.to_string()).ok();
    let url = tauri::Url::parse(&handle.url()).map_err(|e| e.to_string())?;
    *state.server.lock().unwrap() = Some(handle);
    if let Some(window) = app.get_webview_window("main") {
        window.navigate(url).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn boot_or_show_error(app: &tauri::AppHandle) {
    if let Err(err) = boot(app) {
        *app.state::<AppState>().boot_error.lock().unwrap() = err;
        if let Some(window) = app.get_webview_window("main")
            && let Ok(url) = tauri::Url::parse("http://tauri.localhost/error.html")
        {
            let _ = window.navigate(url);
        }
    }
}

#[tauri::command]
async fn retry_backend(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || boot(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_boot_log(app: tauri::AppHandle) -> String {
    app.state::<AppState>().boot_error.lock().unwrap().clone()
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

pub fn main() {
    tauri::Builder::default()
        // Pairing QR codes for device sync (Settings → Sync).
        .plugin(tauri_plugin_barcode_scanner::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            app.manage(AppState {
                server: Mutex::new(None),
                data_dir,
                boot_error: Mutex::new(String::new()),
            });
            let handle = app.handle().clone();
            // Off the main thread: opening the DB and hashing take a moment.
            std::thread::spawn(move || boot_or_show_error(&handle));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![retry_backend, get_boot_log, quit_app])
        .build(tauri::generate_context!())
        .expect("error building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event
                && let Some(mut server) = app.state::<AppState>().server.lock().unwrap().take()
            {
                server.stop();
            }
        });
}
