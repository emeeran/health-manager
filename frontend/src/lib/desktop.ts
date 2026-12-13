/**
 * Desktop (Tauri) detection. Tauri injects `window.__TAURI_INTERNALS__` (v2)
 * or `window.__TAURI__` (v1 compat) before any app code runs, so this is a
 * reliable synchronous check. Mirrors desktop/stub/error.html.
 */
export function isDesktopApp(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

/** The Android app (Tauri shell + in-process Rust backend). */
export function isAndroidApp(): boolean {
  return (
    isDesktopApp() &&
    typeof navigator !== "undefined" &&
    /Android/i.test(navigator.userAgent)
  );
}
