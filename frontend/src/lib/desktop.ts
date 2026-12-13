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

interface TauriInternals {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

/**
 * Scan a QR code with the camera (tauri-plugin-barcode-scanner, Android
 * only). Resolves to the code's text; rejects if the camera is refused or
 * the scan is cancelled.
 */
export async function scanQrCode(): Promise<string> {
  const internals = (
    window as unknown as { __TAURI_INTERNALS__?: TauriInternals }
  ).__TAURI_INTERNALS__;
  if (!internals) throw new Error("Scanning needs the Android app");
  const result = await internals.invoke<{ content: string }>(
    "plugin:barcode-scanner|scan",
    { windowed: false, formats: ["QR_CODE"] },
  );
  return result.content;
}
