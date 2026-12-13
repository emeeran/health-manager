//! Tauri shell for Family Health Manager.
//!
//! Desktop: the Python backend runs as a PyInstaller sidecar (desktop.rs).
//! Android: Python can't run there, so the Rust port of the backend
//! (`server/`, crate hm-server) runs in-process instead (mobile.rs).
//! Either way the webview loads the SPA from the local server, same-origin,
//! so the httpOnly auth cookies stay first-party over plain HTTP.

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn main() {
    #[cfg(desktop)]
    desktop::main();
    #[cfg(mobile)]
    mobile::main();
}
