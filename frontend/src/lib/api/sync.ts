import { apiRequest } from "../api-client";

/** Device sync (docs/SYNC.md): pair devices, then merge over Wi-Fi or by
 * moving a sync file between them. */

export interface SyncPeer {
  id: string;
  device_id: string | null;
  name: string;
  /** false until the other device has answered (Wi-Fi hello or first file). */
  paired: boolean;
  urls: string[];
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface SyncStatus {
  device_id: string;
  device_name: string;
  lan_enabled: boolean;
  listening: boolean;
  listen_error: string | null;
  port: number;
  urls: string[];
  peers: SyncPeer[];
}

export interface SyncCounts {
  rows: number;
  tombstones: number;
  blobs: number;
}

export interface SyncSummary {
  sent: SyncCounts;
  received: SyncCounts;
  skipped: number;
  at: string;
}

export const SYNC_STATUS_KEY = "/sync/status";

/** Long enough for many attachments over a slow network. */
const SYNC_TIMEOUT_MS = 10 * 60 * 1000;

export function getSyncStatus(): Promise<SyncStatus> {
  return apiRequest<SyncStatus>(SYNC_STATUS_KEY);
}

export function updateSyncSettings(body: {
  device_name?: string;
  lan_enabled?: boolean;
}): Promise<SyncStatus> {
  return apiRequest<SyncStatus>("/sync/settings", { method: "PUT", body });
}

export function createPairingCode(): Promise<{
  peer: SyncPeer;
  code: string;
  urls: string[];
}> {
  return apiRequest("/sync/pairing", { method: "POST" });
}

export function addPeer(
  code: string,
): Promise<{ peer: SyncPeer; reachable: boolean }> {
  return apiRequest("/sync/peers", { method: "POST", body: { code } });
}

export function removePeer(id: string): Promise<void> {
  return apiRequest<void>(`/sync/peers/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function syncNow(id: string): Promise<SyncSummary> {
  return apiRequest<SyncSummary>(`/sync/peers/${encodeURIComponent(id)}/sync`, {
    method: "POST",
    timeoutMs: SYNC_TIMEOUT_MS,
  });
}

/** Direct download URL (Content-Disposition: attachment, cookies sent). */
export function syncFileUrl(id: string): string {
  return `/api/v1/sync/peers/${encodeURIComponent(id)}/file`;
}

/** Save the sync file in a folder on the device running the backend —
 * used on the phone, whose webview can't download. */
export function saveSyncFile(
  id: string,
): Promise<{ path: string; filename: string; sent: SyncCounts }> {
  return apiRequest(`/sync/peers/${encodeURIComponent(id)}/export`, {
    method: "POST",
    timeoutMs: SYNC_TIMEOUT_MS,
  });
}

export function importSyncFile(file: File): Promise<{
  peer: SyncPeer;
  received: SyncCounts;
  skipped: number;
}> {
  const body = new FormData();
  body.append("file", file);
  return apiRequest("/sync/import", {
    method: "POST",
    body,
    timeoutMs: SYNC_TIMEOUT_MS,
  });
}
