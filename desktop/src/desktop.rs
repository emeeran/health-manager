//! Desktop shell: spawns the PyInstaller backend sidecar, waits for
//! readiness, then navigates the webview to the backend-served SPA
//! (same-origin so httpOnly cookies stay first-party over plain HTTP).

use std::io::Read;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::Manager;

struct AppState {
    child: Mutex<Option<Child>>,
    port: u16,
    data_dir: PathBuf,
}

/// Find the pid holding a LISTEN socket on `port` by matching the socket
/// inode between /proc/net/tcp and /proc/*/fd (Linux-only, like
/// kill_process_tree below).
fn find_listener_pid(port: u16) -> Option<u32> {
    // /proc/net/tcp columns: sl local_address rem_address st … inode —
    // addresses are hex "AABBCCDD:PORT", st 0A = LISTEN, inode is field 9.
    let mut wanted_inode: Option<String> = None;
    let tcp = std::fs::read_to_string("/proc/net/tcp").ok()?;
    for line in tcp.lines().skip(1) {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 10 || fields[3] != "0A" {
            continue;
        }
        if let Some((_, port_hex)) = fields[1].rsplit_once(':')
            && u16::from_str_radix(port_hex, 16).ok() == Some(port)
        {
            wanted_inode = Some(fields[9].to_string());
            break;
        }
    }
    let inode = wanted_inode?;
    let needle = format!("socket:[{inode}]");
    for entry in std::fs::read_dir("/proc").ok()?.flatten() {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        let Ok(fds) = std::fs::read_dir(format!("/proc/{pid}/fd")) else {
            continue;
        };
        for fd in fds.flatten() {
            if let Ok(link) = std::fs::read_link(fd.path())
                && link.to_string_lossy() == needle
            {
                return Some(pid);
            }
        }
    }
    None
}

/// True when the pid is one of our PyInstaller sidecars (stale orphan from a
/// crashed session — never the dev server or an unrelated process).
fn is_our_sidecar(pid: u32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/cmdline"))
        .map(|cmd| cmd.contains("health-manager-backend"))
        .unwrap_or(false)
}

/// Kill a stale sidecar and wait for it to release `port`.
fn reclaim_port(pid: u32, port: u16) -> bool {
    kill_process_tree(pid);
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if TcpStream::connect(("127.0.0.1", port)).is_err() {
            return true;
        }
        thread::sleep(Duration::from_millis(200));
    }
    false
}

fn pick_stable_port(data_dir: &std::path::Path) -> u16 {
    // Persist the port so the webview origin (localStorage/SW scope
    // includes it) stays stable across launches. If the port is held by a
    // stale sidecar from a crashed/killed session (kill_process_tree in
    // kill_sidecar can't run on SIGKILL), reclaim it instead of spawning a
    // second backend on a random port and orphaning the first.
    let port_file = data_dir.join("backend.port");
    if let Ok(text) = std::fs::read_to_string(&port_file)
        && let Ok(port) = text.trim().parse::<u16>()
    {
        if TcpStream::connect(("127.0.0.1", port)).is_err() {
            return port; // free — reuse it
        }
        if let Some(pid) = find_listener_pid(port)
            && is_our_sidecar(pid)
            && reclaim_port(pid, port)
        {
            return port; // reclaimed — origin stays stable
        }
    }
    // Bind :0 and read the assigned port.
    std::net::TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr().map(|a| a.port()))
        .unwrap_or(8321)
}

#[derive(Debug, PartialEq)]
enum Readiness {
    Ready,
    /// The sidecar exited before becoming ready (crash, refused key, …).
    Exited(String),
    TimedOut,
}

fn wait_until_ready(
    port: u16,
    timeout: Duration,
    mut exited: impl FnMut() -> Option<String>,
) -> Readiness {
    // Raw HTTP/1.0 GET: a TCP connect is not enough — uvicorn binds
    // before the lifespan (migrations) finishes. Poll the child too, so a
    // backend that dies on startup fails in ~0.5 s instead of the timeout.
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Some(status) = exited() {
            return Readiness::Exited(status);
        }
        if let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port)) {
            let request = format!("GET /api/v1/health/ready HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n");
            if std::io::Write::write_all(&mut stream, request.as_bytes()).is_ok() {
                // Status line: "HTTP/1.1 200 OK" — bytes 9..12 are the
                // status code regardless of version formatting.
                let mut first = [0u8; 12];
                if stream.read_exact(&mut first).is_ok()
                    && first.starts_with(b"HTTP/")
                    && &first[9..12] == b"200"
                {
                    return Readiness::Ready;
                }
            }
        }
        thread::sleep(Duration::from_millis(500));
    }
    Readiness::TimedOut
}

const LOG_NAME: &str = "backend.log";
const LOG_ROTATE_BYTES: u64 = 2 * 1024 * 1024;
const LOG_TAIL_BYTES: u64 = 64 * 1024;

/// Open the backend log for appending (keeping the previous run's crash
/// evidence), rotating to backend.log.1 once it passes LOG_ROTATE_BYTES.
fn open_log(data_dir: &Path) -> std::io::Result<std::fs::File> {
    let path = data_dir.join(LOG_NAME);
    if std::fs::metadata(&path).map(|m| m.len() > LOG_ROTATE_BYTES).unwrap_or(false) {
        let _ = std::fs::rename(&path, data_dir.join(format!("{LOG_NAME}.1")));
    }
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(&path)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    std::io::Write::write_all(&mut file, format!("\n=== backend start (unix {stamp}) ===\n").as_bytes())?;
    Ok(file)
}

/// Last LOG_TAIL_BYTES of the log — enough for the error page, bounded
/// now that the file is appended to across launches.
fn read_log_tail(path: &Path) -> std::io::Result<String> {
    use std::io::{Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(LOG_TAIL_BYTES)))?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf)?;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn spawn_backend(resource_dir: &Path, port: u16, data_dir: &Path) -> std::io::Result<Child> {
    // Resource mapping "binaries/health-manager-backend/": "backend/"
    // FLATTENS the onedir — the binary lands directly under backend/.
    let exe = resource_dir.join("backend/health-manager-backend");
    if !exe.exists() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("sidecar missing: {}", exe.display()),
        ));
    }
    let log = open_log(data_dir)?;
    let log_err = log.try_clone()?;
    Command::new(exe)
        .arg(format!("--port={port}"))
        .env("APP_ENV", "desktop")
        .env("HM_PORT", port.to_string())
        .current_dir(data_dir)
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err))
        .spawn()
}

fn kill_process_tree(pid: u32) {
    // Collect descendants via /proc, SIGTERM all, then SIGKILL survivors.
    let mut to_kill: Vec<i32> = vec![pid as i32];
    loop {
        let mut grew = false;
        if let Ok(entries) = std::fs::read_dir("/proc") {
            for entry in entries.flatten() {
                let name = entry.file_name().into_string().unwrap_or_default();
                let Ok(ppid) = name.parse::<i32>() else { continue };
                let Ok(stat) = std::fs::read_to_string(format!("/proc/{ppid}/stat")) else { continue };
                // ppid is the 4th field, but comm may contain spaces → find last ')'.
                let Some(rest) = stat.rsplit_once(')').map(|(_, r)| r) else { continue };
                let fields: Vec<&str> = rest.split_whitespace().collect();
                if fields.len() < 2 {
                    continue;
                }
                let parent = fields[1].parse::<i32>().unwrap_or(-1);
                if to_kill.contains(&parent) && !to_kill.contains(&ppid) {
                    to_kill.push(ppid);
                    grew = true;
                }
            }
        }
        if !grew {
            break;
        }
    }
    for p in &to_kill {
        unsafe { libc::kill(*p, libc::SIGTERM); }
    }
    // Give uvicorn time to stop the scheduler and checkpoint SQLite before
    // escalating; most shutdowns finish well inside this window.
    let deadline = Instant::now() + SHUTDOWN_GRACE;
    while Instant::now() < deadline && to_kill.iter().any(|p| is_running(*p)) {
        thread::sleep(Duration::from_millis(100));
    }
    for p in to_kill.iter().filter(|p| is_running(**p)) {
        unsafe { libc::kill(*p, libc::SIGKILL); }
    }
}

const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);

/// Alive and not a zombie (an exited child stays in /proc until reaped).
fn is_running(pid: i32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()
        .and_then(|stat| {
            stat.rsplit_once(')')
                .and_then(|(_, rest)| rest.split_whitespace().next().map(|s| s != "Z"))
        })
        .unwrap_or(false)
}

fn boot(app: &tauri::AppHandle) -> Result<(), String> {
    let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
    let state = app.state::<AppState>();
    let data_dir = state.data_dir.clone();
    let port = state.port;

    // Retry path: a previous (slow or wedged) backend may still hold the
    // port — stop it first or the new one cannot bind.
    kill_sidecar(&state.child);
    let child = spawn_backend(&resource_dir, port, &data_dir)
        .map_err(|e| format!("failed to spawn backend: {e}"))?;
    *state.child.lock().unwrap() = Some(child);

    // The log file is the source of truth; see get_boot_log.
    let exited = || {
        let mut guard = state.child.lock().unwrap();
        let status = guard.as_mut()?.try_wait().ok().flatten()?;
        guard.take(); // reaped — nothing left to kill
        Some(status.to_string())
    };
    match wait_until_ready(port, Duration::from_secs(90), exited) {
        Readiness::Ready => {}
        Readiness::Exited(status) => return Err(format!("backend exited during startup ({status})")),
        Readiness::TimedOut => {
            kill_sidecar(&state.child);
            return Err(format!("backend not ready on port {port} after 90s"));
        }
    }
    let url = tauri::Url::parse(&format!("http://127.0.0.1:{port}/")).map_err(|e| e.to_string())?;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.navigate(url);
    }
    Ok(())
}

/// Async + spawn_blocking: a sync command runs on the main thread, and boot
/// can block for up to 90 s, which would freeze the window.
#[tauri::command]
async fn retry_backend(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || boot(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_boot_log(app: tauri::AppHandle) -> String {
    let state = app.state::<AppState>();
    read_log_tail(&state.data_dir.join(LOG_NAME)).unwrap_or_else(|_| "no log yet".into())
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

pub fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Second launch: bring the existing window back, even if it
            // was hidden to the tray or minimised.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            let data_dir = dirs_data();
            std::fs::create_dir_all(data_dir.join("data")).ok();
            // Health data + config.env (keys) live here: owner-only.
            {
                use std::os::unix::fs::PermissionsExt;
                for dir in [data_dir.clone(), data_dir.join("data")] {
                    let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
                }
            }
            let port = pick_stable_port(&data_dir);
            std::fs::write(data_dir.join("backend.port"), port.to_string()).ok();
            app.manage(AppState {
                child: Mutex::new(None),
                port,
                data_dir,
            });

            let handle = app.handle().clone();
            thread::spawn(move || {
                if let Err(err) = boot(&handle) {
                    eprintln!("boot failed: {err}");
                    if let Some(window) = handle.get_webview_window("main") {
                        let _ = window.navigate(tauri::Url::parse("tauri://localhost/error.html").unwrap());
                    }
                }
            });

            // Tray: Show / Quit.
            let tray = tauri::menu::MenuBuilder::new(app)
                .text("show", "Show")
                .text("quit", "Quit")
                .build()?;
            let tray_handle = app.tray_by_id("main-tray").expect("tray icon configured");
            tray_handle.set_menu(Some(tray))?;
            tray_handle.on_menu_event(|app, event| match event.id().as_ref() {
                "show" => {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                }
                "quit" => app.exit(0),
                _ => {}
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            retry_backend,
            get_boot_log,
            quit_app
        ])
        .build(tauri::generate_context!())
        .expect("error building tauri application")
        .run(|app_handle, event| {
            // ExitRequested covers window close / app.exit; Exit is the
            // final event on every path. kill_sidecar is idempotent.
            if matches!(event, tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit) {
                kill_sidecar(&app_handle.state::<AppState>().child);
            }
        });
}

fn kill_sidecar(mutex: &Mutex<Option<Child>>) {
    // Take the child so a second call (ExitRequested then Exit) is a no-op.
    let Some(mut child) = mutex.lock().unwrap().take() else { return };
    kill_process_tree(child.id());
    let _ = child.kill();
    let _ = child.wait(); // reap — no zombie left behind
}

fn dirs_data() -> PathBuf {
    // ~/.local/share/com.healthmanager.v2
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME")
        && !xdg.is_empty()
    {
        return PathBuf::from(xdg).join("com.healthmanager.v2");
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
    PathBuf::from(home)
        .join(".local/share/com.healthmanager.v2")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_listener_pid() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert_eq!(find_listener_pid(port), Some(std::process::id()));
    }

    #[test]
    fn closed_port_has_no_listener_pid() {
        // Take a port just long enough to know it was free, then drop it.
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        assert_eq!(find_listener_pid(port), None);
    }

    #[test]
    fn readiness_reports_early_exit_without_waiting_for_timeout() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let start = Instant::now();
        let got = wait_until_ready(port, Duration::from_secs(30), || Some("exit status: 1".into()));
        assert_eq!(got, Readiness::Exited("exit status: 1".into()));
        assert!(start.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn readiness_times_out_when_nothing_listens() {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert_eq!(wait_until_ready(port, Duration::from_millis(50), || None), Readiness::TimedOut);
    }

    #[test]
    fn log_appends_across_launches_and_tail_is_bounded() {
        let dir = std::env::temp_dir().join(format!("hm-log-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for run in ["first run crashed", "second run"] {
            let mut f = open_log(&dir).unwrap();
            std::io::Write::write_all(&mut f, run.as_bytes()).unwrap();
        }
        let log = read_log_tail(&dir.join(LOG_NAME)).unwrap();
        assert!(log.contains("first run crashed") && log.contains("second run"));

        std::fs::write(dir.join(LOG_NAME), vec![b'x'; (LOG_TAIL_BYTES * 2) as usize]).unwrap();
        assert_eq!(read_log_tail(&dir.join(LOG_NAME)).unwrap().len() as u64, LOG_TAIL_BYTES);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn kill_process_tree_stops_a_child_and_its_grandchild() {
        let mut child = Command::new("sh").args(["-c", "sleep 30 & wait"]).spawn().unwrap();
        thread::sleep(Duration::from_millis(200));
        kill_process_tree(child.id());
        let status = child.wait().unwrap();
        assert!(!status.success());
        assert!(!is_running(child.id() as i32));
    }

    #[test]
    fn test_process_is_not_our_sidecar() {
        // The test harness binary is never named health-manager-backend,
        // so a stale-sidecar check must not match it.
        assert!(!is_our_sidecar(std::process::id()));
    }
}
