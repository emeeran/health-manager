import {
  AlertTriangle,
  Check,
  Loader2,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import useSWR from "swr";
import { getHousehold } from "../../lib/api/household";
import {
  SCAN_AI_DEFAULT_URLS,
  SCAN_AI_PROVIDER_LABELS,
  getScanAiSettings,
  listScanAiModels,
  updateScanAiSettings,
  type ScanAiProvider,
  type ScanAiSettings,
} from "../../lib/api/scan-ai";
import { INPUT_CLASS, errorMessage } from "../../lib/utils";

const PROVIDERS = Object.keys(SCAN_AI_PROVIDER_LABELS) as ScanAiProvider[];
const MODEL_HINTS: Record<ScanAiProvider, string> = {
  ollama: "e.g. qwen2.5:7b",
  openai: "e.g. the provider's model id",
  anthropic: "claude-opus-5-5",
};

/** True when the URL points at this machine or the local network. */
export function isLocalUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return false;
  }
  return (
    host === "localhost" ||
    host.endsWith(".local") ||
    host === "::1" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

/**
 * Settings → Household: the optional AI provider that structures scanned
 * records. Off by default; household admins configure it.
 */
export function ScanAiSection() {
  const { data: household } = useSWR("/household", getHousehold);
  const { data: settings, mutate } = useSWR(
    "/scan-ai/settings",
    getScanAiSettings,
  );

  return (
    <section
      aria-label="AI reading"
      className="space-y-3 rounded-xl border border-border bg-card p-5 shadow-sm"
    >
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <Sparkles className="size-4 text-primary" aria-hidden />
        AI reading for scanned records
      </h2>
      <p className="text-sm text-muted-foreground">
        Off by default. Scans are always read on this device first. With this
        on, the text that was read, and the photographed or scanned pages
        themselves, are sent to the model you choose, so it can read handwriting
        and fill in the form more accurately. Pick a model that accepts images
        (for Ollama, a vision model such as llava or qwen2.5vl). Nothing is
        saved until you approve it.
      </p>
      {settings && household?.my_role === "admin" ? (
        <ScanAiForm settings={settings} onSaved={(s) => mutate(s, false)} />
      ) : settings ? (
        <p className="text-sm">
          {settings.enabled
            ? `On — ${settings.model} (${SCAN_AI_PROVIDER_LABELS[settings.provider]}).`
            : "Off."}{" "}
          <span className="text-muted-foreground">
            Only household admins can change this.
          </span>
        </p>
      ) : null}
    </section>
  );
}

function ScanAiForm({
  settings,
  onSaved,
}: {
  settings: ScanAiSettings;
  onSaved: (s: ScanAiSettings) => void;
}) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [provider, setProvider] = useState(settings.provider);
  const [baseUrl, setBaseUrl] = useState(settings.base_url);
  const [model, setModel] = useState(settings.model);
  const [apiKey, setApiKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [models, setModels] = useState<string[] | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The stored key only applies while the provider is unchanged.
  const keySaved =
    settings.has_api_key && provider === settings.provider && !removeKey;
  const needsKey = provider !== "ollama";
  const local = isLocalUrl(baseUrl);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 2000);
    return () => clearTimeout(timer);
  }, [saved]);

  function changeProvider(next: ScanAiProvider) {
    // Swap in the new default unless the URL was customised.
    if (baseUrl === SCAN_AI_DEFAULT_URLS[provider] || !baseUrl.trim()) {
      setBaseUrl(SCAN_AI_DEFAULT_URLS[next]);
    }
    setProvider(next);
    setModels(null);
    setModel(next === "anthropic" ? "claude-opus-5-5" : "");
    setApiKey("");
    setError(null);
  }

  async function loadModels() {
    setLoadingModels(true);
    setError(null);
    try {
      const res = await listScanAiModels({
        provider,
        base_url: baseUrl,
        ...(apiKey.trim() ? { api_key: apiKey } : {}),
      });
      setModels(res.models);
      if (!model && res.models.length) setModel(res.models[0]!);
      if (!res.models.length)
        setError("Connected, but no models are installed.");
    } catch (err) {
      setModels(null);
      setError(errorMessage(err, "Could not connect."));
    } finally {
      setLoadingModels(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await updateScanAiSettings({
        enabled,
        provider,
        base_url: baseUrl,
        model,
        ...(apiKey.trim()
          ? { api_key: apiKey }
          : removeKey
            ? { api_key: "" }
            : {}),
      });
      onSaved(next);
      setApiKey("");
      setRemoveKey(false);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err, "Could not save."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="size-4 accent-primary"
        />
        Use AI to fill in scanned records
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm font-medium">
          Provider
          <select
            value={provider}
            onChange={(e) => changeProvider(e.target.value as ScanAiProvider)}
            className={INPUT_CLASS}
          >
            {PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {SCAN_AI_PROVIDER_LABELS[p]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Server URL
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            className={INPUT_CLASS}
          />
        </label>
        {needsKey && (
          <label className="space-y-1.5 text-sm font-medium">
            API key
            <input
              type="password"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                setRemoveKey(false);
              }}
              autoComplete="off"
              placeholder={keySaved ? "Saved — leave blank to keep" : ""}
              className={INPUT_CLASS}
            />
            {keySaved && (
              <button
                type="button"
                onClick={() => setRemoveKey(true)}
                className="text-xs font-normal text-muted-foreground underline hover:text-foreground"
              >
                Remove saved key
              </button>
            )}
          </label>
        )}
        <label className="space-y-1.5 text-sm font-medium">
          Model
          <div className="flex gap-2">
            {models && models.length > 0 ? (
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className={INPUT_CLASS}
              >
                {!models.includes(model) && model && (
                  <option value={model}>{model}</option>
                )}
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={MODEL_HINTS[provider]}
                autoComplete="off"
                spellCheck={false}
                className={INPUT_CLASS}
              />
            )}
            <button
              type="button"
              onClick={() => void loadModels()}
              disabled={loadingModels || !baseUrl.trim()}
              aria-label="Load models from the server"
              title="Test the connection and list models"
              className="flex shrink-0 items-center justify-center rounded-lg border border-border px-3 text-sm transition-colors hover:bg-muted disabled:opacity-60"
            >
              {loadingModels ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : (
                <RefreshCw className="size-4" aria-hidden />
              )}
            </button>
          </div>
        </label>
      </div>

      {!local && (
        <p
          role="note"
          className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-foreground"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            This is a cloud service: the text of every scanned record (names,
            results, medicines) will be sent to it and handled under its terms.
            A local model (Ollama) keeps it on your network.
          </span>
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={busy}
          className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {busy ? (
            <Loader2 className="size-4 animate-spin" aria-hidden />
          ) : saved ? (
            <Check className="size-4" aria-hidden />
          ) : null}
          Save
        </button>
        {models && models.length > 0 && !error && (
          <span className="text-sm text-muted-foreground">
            Connected — {models.length} model{models.length === 1 ? "" : "s"}{" "}
            available.
          </span>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </form>
  );
}
