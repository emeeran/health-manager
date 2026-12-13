import {
  CheckCircle2,
  Copy,
  Download,
  FileUp,
  Link2,
  Loader2,
  QrCode,
  RefreshCw,
  ScanLine,
  Smartphone,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import QRCode from "react-qr-code";
import useSWR from "swr";
import {
  SYNC_STATUS_KEY,
  addPeer,
  createPairingCode,
  getSyncStatus,
  importSyncFile,
  removePeer,
  saveSyncFile,
  syncFileUrl,
  syncNow,
  updateSyncSettings,
  type SyncPeer,
  type SyncStatus,
} from "../../lib/api/sync";
import { isAndroidApp, scanQrCode } from "../../lib/desktop";
import { useI18n } from "../../lib/i18n";
import { INPUT_CLASS, errorMessage, formatDateTime } from "../../lib/utils";
import { useConfirm } from "../shared/confirm-dialog";

/** "{name} …" → value; unknown placeholders stay as written. */
export function fill(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

const BUTTON =
  "flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs transition-colors hover:bg-muted disabled:opacity-60";
const PRIMARY =
  "flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60";

export function SyncSection() {
  const { t } = useI18n();
  const s = t.settings.sync;
  const confirm = useConfirm();
  const android = isAndroidApp();
  const [pairing, setPairing] = useState<string | null>(null);
  const { data: status, mutate } = useSWR<SyncStatus>(
    SYNC_STATUS_KEY,
    getSyncStatus,
    // While a code is on screen, notice the other device pairing.
    { refreshInterval: pairing ? 3000 : 0 },
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const [copied, setCopied] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  async function run(key: string, action: () => Promise<string | null>) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const message = await action();
      if (message) setNotice(message);
    } catch (err) {
      setError(errorMessage(err, s.failed));
    } finally {
      setBusy(null);
      await mutate();
    }
  }

  async function saveName() {
    const value = name?.trim();
    setName(null);
    if (!value || value === status?.device_name) return;
    await run("name", async () => {
      await updateSyncSettings({ device_name: value });
      return null;
    });
  }

  function toggleWifi(on: boolean) {
    void run("wifi", async () => {
      await updateSyncSettings({ lan_enabled: on });
      return null;
    });
  }

  function showCode() {
    void run("code", async () => {
      const { code } = await createPairingCode();
      setPairing(code);
      setCopied(false);
      return null;
    });
  }

  async function copyCode() {
    if (!pairing) return;
    try {
      await navigator.clipboard.writeText(pairing);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function pairWith(code: string) {
    void run("pair", async () => {
      const { peer, reachable } = await addPeer(code);
      setPasted("");
      return fill(reachable ? s.paired : s.pairedOffline, { name: peer.name });
    });
  }

  function handlePaste(event: FormEvent) {
    event.preventDefault();
    if (pasted.trim()) pairWith(pasted.trim());
  }

  function scan() {
    void run("scan", async () => {
      const code = await scanQrCode();
      const { peer, reachable } = await addPeer(code);
      return fill(reachable ? s.paired : s.pairedOffline, { name: peer.name });
    });
  }

  function handleSync(peer: SyncPeer) {
    void run(`sync:${peer.id}`, async () => {
      const out = await syncNow(peer.id);
      return fill(s.synced, {
        name: peer.name,
        received: out.received.rows + out.received.tombstones,
        files: out.received.blobs,
        sent: out.sent.rows + out.sent.tombstones,
      });
    });
  }

  function handleSaveFile(peer: SyncPeer) {
    void run(`file:${peer.id}`, async () => {
      const { path } = await saveSyncFile(peer.id);
      return fill(s.savedTo, { path });
    });
  }

  async function handleRemove(peer: SyncPeer) {
    const ok = await confirm({
      title: fill(s.removeTitle, { name: peer.name }),
      message: s.removeMessage,
      confirmLabel: s.remove,
      tone: "danger",
    });
    if (!ok) return;
    void run(`remove:${peer.id}`, async () => {
      await removePeer(peer.id);
      return null;
    });
  }

  function handleImport(file: File | undefined) {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    void run("import", async () => {
      const out = await importSyncFile(file);
      return fill(s.imported, {
        name: out.peer.name,
        received: out.received.rows + out.received.tombstones,
        files: out.received.blobs,
      });
    });
  }

  const pendingPairing =
    pairing !== null && status?.peers.some((p) => !p.paired) === true;

  return (
    <section
      aria-label={s.heading}
      className="space-y-5 rounded-xl border border-border bg-card p-5 shadow-sm"
    >
      <div className="space-y-1">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <RefreshCw className="size-4 text-primary" aria-hidden />
          {s.heading}
        </h2>
        <p className="text-sm text-muted-foreground">{s.description}</p>
      </div>

      {notice && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg bg-primary/10 px-3 py-2 text-sm"
        >
          <CheckCircle2
            className="mt-0.5 size-4 shrink-0 text-primary"
            aria-hidden
          />
          <span className="break-words">{notice}</span>
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          {error}
        </p>
      )}

      {status && (
        <div className="space-y-3">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{s.deviceName}</span>
            <input
              className={INPUT_CLASS}
              value={name ?? status.device_name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => void saveName()}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
          </label>

          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4"
              checked={status.lan_enabled}
              disabled={busy === "wifi"}
              onChange={(e) => toggleWifi(e.target.checked)}
            />
            <span className="space-y-0.5">
              <span className="block font-medium">{s.wifi}</span>
              <span className="block text-muted-foreground">{s.wifiHint}</span>
              {status.lan_enabled && (
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {status.listening && status.urls.length > 0 ? (
                    <>
                      <Wifi className="size-3.5 text-primary" aria-hidden />
                      {s.reachableAt}{" "}
                      {status.urls
                        .map((u) => u.replace(/^https?:\/\//, ""))
                        .join(", ")}
                    </>
                  ) : (
                    <>
                      <WifiOff className="size-3.5" aria-hidden />
                      {status.listen_error ?? s.notReachable}
                    </>
                  )}
                </span>
              )}
            </span>
          </label>
        </div>
      )}

      <div className="space-y-3 border-t border-border pt-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Link2 className="size-4 text-primary" aria-hidden />
          {s.pairHeading}
        </h3>
        {pairing ? (
          <div className="space-y-3 rounded-lg border border-border p-4">
            <p className="text-sm text-muted-foreground">{s.codeHelp}</p>
            <div className="mx-auto w-fit rounded-lg bg-white p-3">
              <QRCode value={pairing} size={208} />
            </div>
            <code className="block max-h-24 overflow-auto break-all rounded bg-muted px-2 py-1.5 text-xs">
              {pairing}
            </code>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={BUTTON}
                onClick={() => void copyCode()}
              >
                <Copy className="size-3.5" aria-hidden />
                {copied ? s.copied : s.copy}
              </button>
              <button
                type="button"
                className={BUTTON}
                onClick={() => setPairing(null)}
              >
                {s.hideCode}
              </button>
              {pendingPairing && (
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  {s.waiting}
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={PRIMARY}
              disabled={busy === "code"}
              onClick={showCode}
            >
              <QrCode className="size-4" aria-hidden />
              {s.showCode}
            </button>
            {android && (
              <button
                type="button"
                className={PRIMARY}
                disabled={busy === "scan"}
                onClick={scan}
              >
                {busy === "scan" || busy === "pair" ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                ) : (
                  <ScanLine className="size-4" aria-hidden />
                )}
                {s.scan}
              </button>
            )}
          </div>
        )}
        <form onSubmit={handlePaste} className="flex gap-2">
          <input
            className={INPUT_CLASS}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            placeholder={s.pastePlaceholder}
            aria-label={s.pastePlaceholder}
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="submit"
            className={BUTTON}
            disabled={!pasted.trim() || busy === "pair"}
          >
            {s.pair}
          </button>
        </form>
      </div>

      <div className="space-y-3 border-t border-border pt-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Smartphone className="size-4 text-primary" aria-hidden />
          {s.devices}
        </h3>
        {status && status.peers.length === 0 && (
          <p className="text-sm text-muted-foreground">{s.noDevices}</p>
        )}
        <ul className="divide-y divide-border">
          {status?.peers.map((peer) => (
            <li
              key={peer.id}
              className="flex flex-wrap items-center justify-between gap-3 py-3"
            >
              <div className="min-w-0 space-y-0.5 text-sm">
                <p className="font-medium">{peer.name}</p>
                <p className="text-xs text-muted-foreground">
                  {!peer.paired
                    ? s.waiting
                    : peer.last_sync_at
                      ? `${s.lastSync}: ${formatDateTime(peer.last_sync_at)}`
                      : s.never}
                </p>
                {peer.last_error && (
                  <p className="text-xs text-danger">{peer.last_error}</p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={BUTTON}
                  disabled={!peer.paired || busy !== null}
                  onClick={() => handleSync(peer)}
                >
                  <RefreshCw
                    className={`size-3.5 ${busy === `sync:${peer.id}` ? "animate-spin" : ""}`}
                    aria-hidden
                  />
                  {s.syncNow}
                </button>
                {android ? (
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={busy !== null}
                    onClick={() => handleSaveFile(peer)}
                  >
                    <Download className="size-3.5" aria-hidden />
                    {s.syncFile}
                  </button>
                ) : (
                  <a href={syncFileUrl(peer.id)} download className={BUTTON}>
                    <Download className="size-3.5" aria-hidden />
                    {s.syncFile}
                  </a>
                )}
                <button
                  type="button"
                  className={BUTTON}
                  disabled={busy !== null}
                  onClick={() => void handleRemove(peer)}
                  aria-label={`${s.remove} ${peer.name}`}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-2 border-t border-border pt-4">
        <h3 className="text-sm font-semibold">{s.fileHeading}</h3>
        <p className="text-sm text-muted-foreground">{s.fileHelp}</p>
        <input
          ref={fileInput}
          type="file"
          // Android's picker hides files whose type it doesn't know.
          accept={android ? undefined : ".hmsync"}
          className="hidden"
          onChange={(e) => handleImport(e.target.files?.[0])}
        />
        <button
          type="button"
          className={BUTTON}
          disabled={busy !== null}
          onClick={() => fileInput.current?.click()}
        >
          {busy === "import" ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <FileUp className="size-3.5" aria-hidden />
          )}
          {s.importFile}
        </button>
      </div>
    </section>
  );
}
