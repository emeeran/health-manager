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

/** Native helpers the Android shell injects (desktop/gen/android MainActivity). */
interface AndroidBridge {
  print(title: string): void;
  shareFile(filename: string, mime: string, base64: string): void;
}

function androidBridge(): AndroidBridge | undefined {
  return (window as unknown as { HmAndroid?: AndroidBridge }).HmAndroid;
}

/** Print the current page. The Android WebView ignores window.print(), so
 * there the system print dialog (with "Save as PDF") is opened natively. */
export function printPage(): void {
  const bridge = androidBridge();
  if (bridge) bridge.print(document.title);
  else window.print();
}

/** Save a generated file. The Android WebView cannot download blobs, so
 * there the file goes to the share sheet (Files, Drive, mail, chat…).
 * Returns false when the platform has no native route (use a download). */
export async function shareFileNatively(
  filename: string,
  blob: Blob,
): Promise<boolean> {
  const bridge = androidBridge();
  if (!bridge) return false;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  bridge.shareFile(filename, blob.type, btoa(binary));
  return true;
}
