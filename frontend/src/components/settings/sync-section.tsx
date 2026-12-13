import {
  CheckCircle2,
  Copy,
  Download,
  FileUp,
  Loader2,
  Monitor,
  Plus,
  RefreshCw,
  Smartphone,
  Trash2,
  X,
} from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import useSWR from "swr";
import {
  DISCOVER_KEY,
  SYNC_STATUS_KEY,
  addPeer,
  confirmPairing,
  createPairingCode,
  discoverDevices,
  getSyncStatus,
  importSyncFile,
  pairWith,
  removePeer,
  saveSyncFile,
  setPairingMode,
  syncFileUrl,
  syncNow,
  updateSyncSettings,
  type FoundDevice,
  type SyncPeer,
  type SyncStatus,
} from "../../lib/api/sync";
import { isAndroidApp } from "../../lib/desktop";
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
  const { data: status, mutate } = useSWR<SyncStatus>(
    SYNC_STATUS_KEY,
    getSyncStatus,
    {
      // While adding a device, notice the other side picking this one.
      refreshInterval: (latest) => (latest?.pairing.active ? 2000 : 0),
    },
  );
  const adding = status?.pairing.active === true;
  const session = status?.pairing.session ?? null;
  const { data: found } = useSWR<{ devices: FoundDevice[] }>(
    adding && !session ? DISCOVER_KEY : null,
    discoverDevices,
    { refreshInterval: 3000 },
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [pasted, setPasted] = useState("");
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

  function syncAll() {
    const peers = status?.peers.filter((p) => p.paired) ?? [];
    void run("sync", async () => {
      const total = { received: 0, files: 0, sent: 0 };
      const failures: string[] = [];
      for (const peer of peers) {
        try {
          const out = await syncNow(peer.id);
          total.received += out.received.rows + out.received.tombstones;
          total.files += out.received.blobs;
          total.sent += out.sent.rows + out.sent.tombstones;
        } catch (err) {
          failures.push(errorMessage(err, s.failed));
        }
      }
      if (failures.length) throw new Error(failures.join(" "));
      return fill(s.synced, total);
    });
  }

  function startAdding(on: boolean) {
    void run("add", async () => {
      await mutate(await setPairingMode(on), { revalidate: false });
      return null;
    });
  }

  function pick(target: string) {
    void run("pair", async () => {
      await mutate(await pairWith(target), { revalidate: false });
      setAddress("");
      return null;
    });
  }

  function handleAddress(event: FormEvent) {
    event.preventDefault();
    if (address.trim()) pick(address.trim());
  }

  function handleMatch() {
    void run("confirm", async () => {
      const { peer, synced } = await confirmPairing();
      return fill(synced ? s.paired : s.pairedWaiting, { name: peer.name });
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

  function handleSaveFile(peer: SyncPeer) {
    void run(`file:${peer.id}`, async () => {
      const { path } = await saveSyncFile(peer.id);
      return fill(s.savedTo, { path });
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

  function copyCode() {
    void run("code", async () => {
      const { code } = await createPairingCode();
      await navigator.clipboard.writeText(code);
      return s.copied;
    });
  }

  function handlePaste(event: FormEvent) {
    event.preventDefault();
    const code = pasted.trim();
    if (!code) return;
    void run("paste", async () => {
      const { peer } = await addPeer(code);
      setPasted("");
      return fill(s.pairedByCode, { name: peer.name });
    });
  }

  const peers = status?.peers ?? [];
  const paired = peers.filter((p) => p.paired);
  const candidates = (found?.devices ?? []).filter((d) => !d.paired);
  const myAddress = status?.urls[0]?.replace(/^https?:\/\//, "");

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

      {/* Paired devices + the two main actions */}
      <div className="space-y-3">
        <h3 className="text-sm font-semibold">{s.devices}</h3>
        {status && peers.length === 0 && (
          <p className="text-sm text-muted-foreground">{s.noDevices}</p>
        )}
        <ul className="divide-y divide-border">
          {peers.map((peer) => (
            <li
              key={peer.id}
              className="flex items-center justify-between gap-3 py-2.5"
            >
              <div className="flex min-w-0 items-start gap-2.5 text-sm">
                <Monitor
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <div className="min-w-0">
                  <p className="font-medium">{peer.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {peer.last_sync_at
                      ? `${s.lastSync}: ${formatDateTime(peer.last_sync_at)}`
                      : s.never}
                  </p>
                  {peer.last_error && (
                    <p className="text-xs text-muted-foreground">
                      {peer.last_error}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                className={BUTTON}
                disabled={busy !== null}
                onClick={() => void handleRemove(peer)}
                aria-label={`${s.remove} ${peer.name}`}
              >
                <Trash2 className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          {paired.length > 0 && (
            <button
              type="button"
              className={PRIMARY}
              disabled={busy !== null}
              onClick={syncAll}
            >
              <RefreshCw
                className={`size-4 ${busy === "sync" ? "animate-spin" : ""}`}
                aria-hidden
              />
              {s.syncNow}
            </button>
          )}
          {!adding && (
            <button
              type="button"
              className={paired.length > 0 ? BUTTON : PRIMARY}
              disabled={busy !== null}
              onClick={() => startAdding(true)}
            >
              <Plus className="size-4" aria-hidden />
              {s.addDevice}
            </button>
          )}
        </div>
      </div>

      {/* Add a device */}
      {adding && (
        <div className="space-y-3 rounded-lg border border-primary/40 p-4">
          {session ? (
            <div className="space-y-3 text-center">
              <p className="text-sm font-medium">{s.compareTitle}</p>
              <p
                className="font-mono text-4xl font-semibold tracking-[0.2em]"
                aria-label={session.code.split("").join(" ")}
              >
                {session.code.slice(0, 3)} {session.code.slice(3)}
              </p>
              <p className="text-sm text-muted-foreground">
                {fill(s.compare, { name: session.name })}
              </p>
              <div className="flex justify-center gap-2">
                <button
                  type="button"
                  className={PRIMARY}
                  disabled={busy !== null}
                  onClick={handleMatch}
                >
                  {busy === "confirm" ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                  ) : (
                    <CheckCircle2 className="size-4" aria-hidden />
                  )}
                  {s.match}
                </button>
                <button
                  type="button"
                  className={BUTTON}
                  disabled={busy !== null}
                  onClick={() => startAdding(false)}
                >
                  {s.cancel}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm">{s.addHelp}</p>
                <button
                  type="button"
                  className="rounded p-1 text-muted-foreground hover:bg-muted"
                  onClick={() => startAdding(false)}
                  aria-label={s.cancel}
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
              <ul className="space-y-2">
                {candidates.map((d) => (
                  <li key={d.device_id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg border border-border px-3 py-2.5 text-left text-sm font-medium transition-colors hover:bg-muted disabled:opacity-60"
                      disabled={busy !== null}
                      onClick={() => pick(d.url)}
                    >
                      <Smartphone className="size-4 text-primary" aria-hidden />
                      {d.name}
                      {busy === "pair" && (
                        <Loader2
                          className="ml-auto size-4 animate-spin"
                          aria-hidden
                        />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                {s.searching}
              </p>
              <form onSubmit={handleAddress} className="space-y-1.5">
                <label className="block text-xs text-muted-foreground">
                  {s.notListed}
                </label>
                <div className="flex gap-2">
                  <input
                    className={INPUT_CLASS}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder={s.addressPlaceholder}
                    aria-label={s.notListed}
                    autoComplete="off"
                    inputMode="url"
                  />
                  <button
                    type="submit"
                    className={BUTTON}
                    disabled={!address.trim() || busy !== null}
                  >
                    {s.connect}
                  </button>
                </div>
                {myAddress && (
                  <p className="text-xs text-muted-foreground">
                    {fill(s.thisAddress, { address: myAddress })}
                  </p>
                )}
              </form>
            </>
          )}
        </div>
      )}

      {/* This device */}
      {status && (
        <div className="space-y-3 border-t border-border pt-4">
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
              disabled={busy !== null}
              onChange={(e) =>
                void run("wifi", async () => {
                  await updateSyncSettings({ lan_enabled: e.target.checked });
                  return null;
                })
              }
            />
            <span>
              <span className="block font-medium">{s.autoSync}</span>
              <span className="block text-muted-foreground">
                {status.listen_error ?? s.autoSyncHint}
              </span>
            </span>
          </label>
        </div>
      )}

      {/* No shared Wi-Fi */}
      <details className="border-t border-border pt-4">
        <summary className="cursor-pointer text-sm font-semibold">
          {s.offlineHeading}
        </summary>
        <div className="mt-3 space-y-3">
          <p className="text-sm text-muted-foreground">{s.fileHelp}</p>
          <div className="flex flex-wrap gap-2">
            {paired.map((peer) =>
              android ? (
                <button
                  key={peer.id}
                  type="button"
                  className={BUTTON}
                  disabled={busy !== null}
                  onClick={() => handleSaveFile(peer)}
                >
                  <Download className="size-3.5" aria-hidden />
                  {fill(s.saveFileFor, { name: peer.name })}
                </button>
              ) : (
                <a
                  key={peer.id}
                  href={syncFileUrl(peer.id)}
                  download
                  className={BUTTON}
                >
                  <Download className="size-3.5" aria-hidden />
                  {fill(s.saveFileFor, { name: peer.name })}
                </a>
              ),
            )}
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
          <p className="text-sm text-muted-foreground">{s.codeHelp}</p>
          <button
            type="button"
            className={BUTTON}
            disabled={busy !== null}
            onClick={copyCode}
          >
            <Copy className="size-3.5" aria-hidden />
            {s.copyCode}
          </button>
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
              disabled={!pasted.trim() || busy !== null}
            >
              {s.pair}
            </button>
          </form>
        </div>
      </details>
    </section>
  );
}
