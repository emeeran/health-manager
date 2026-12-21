import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Camera,
  CheckCircle2,
  FileText,
  Loader2,
  ScanLine,
  Upload,
  X,
} from "lucide-react";
import useSWR, { mutate as globalMutate } from "swr";
import { createRecord } from "../../lib/api/records";
import { uploadAttachments } from "../../lib/api/attachments";
import { listMedications } from "../../lib/api/medications";
import { listProviders } from "../../lib/api/providers";
import { getScanAiSettings } from "../../lib/api/scan-ai";
import { recordTypeMeta } from "../../lib/record-types";
import { extractRecord } from "../../lib/scan/extract";
import { SCAN_ACCEPT, ScanAbortedError } from "../../lib/scan/ocr";
import { photosToPdf } from "../../lib/scan/pdf";
import {
  draftFromExtraction,
  saveScannedRecord,
  type ScanDraft,
} from "../../lib/scan/save";
import {
  applyScanToDraft,
  buildRecordPayload,
  canSubmit,
  initialWizardDraft,
  scanDraftFromForm,
  wizardFormError,
  type ScanFilledField,
  type WizardDraft,
} from "../../lib/wizard-state";
import { RECORD_TYPES, type HealthRecord } from "../../lib/types/record";
import { INPUT_CLASS, cn, errorMessage, todayIso } from "../../lib/utils";
import { ScanReview } from "../scan/scan-review";

type ScanState =
  | { status: "idle" }
  | { status: "reading"; label: string; progress: number }
  | { status: "done"; scan: ScanDraft; rawText: string };

/** Highlight for a field the scan filled (until the user edits it). */
const FILLED_CLASS = "ring-2 ring-primary/35";

/**
 * Single-page new-record form. The document field sits beside Type: Scan
 * takes camera photos (one per page, kept as one PDF), Upload picks photos
 * or PDFs. Both are read on this device (OCR, or the household's AI when
 * enabled), the fields the user has not typed in are filled from them, and
 * labs / medicines found are listed to tick. Nothing is saved until
 * "Approve & save"; without a document it is the plain "Create record" form.
 */
export default function RecordWizard({
  memberId,
  onCreated,
}: {
  memberId: string;
  /** Second arg = number of files attached during creation. */
  onCreated: (record: HealthRecord, attachedFiles: number) => void;
}) {
  // The draft and which of its fields a scan filled change together.
  const [form, setForm] = useState<{
    draft: WizardDraft;
    filled: Set<ScanFilledField>;
  }>(() => ({ draft: initialWizardDraft(), filled: new Set() }));
  const { draft, filled } = form;
  // Fields the user typed in: a scan never overwrites them.
  const touchedRef = useRef(new Set<keyof WizardDraft>());
  const [formError, setFormError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<{
    record: HealthRecord;
    list: string[];
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Camera pages (attached as one PDF) and uploaded files (attached as is).
  const [scanPages, setScanPages] = useState<File[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const documentCount = (scanPages.length ? 1 : 0) + files.length;
  const [scanState, setScanState] = useState<ScanState>({ status: "idle" });
  const [scanError, setScanError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  // Provider directory feeds the Doctor/Provider autocomplete; the API
  // call is cheap and the list is small.
  const { data: providers = [] } = useSWR("/providers", listProviders);
  const { data: aiSettings } = useSWR("/scan-ai/settings", getScanAiSettings);
  const { data: activeMeds } = useSWR(["medications", memberId], () =>
    listMedications(memberId),
  );
  const tracked = useMemo(
    () =>
      new Set(
        (activeMeds ?? [])
          .filter((m) => m.status === "active")
          .map((m) => m.medicine.trim().toLowerCase()),
      ),
    [activeMeds],
  );

  function update<K extends keyof WizardDraft>(key: K, value: WizardDraft[K]) {
    touchedRef.current.add(key);
    setForm((prev) => {
      const nextFilled = new Set(prev.filled);
      nextFilled.delete(key as ScanFilledField);
      return { draft: { ...prev.draft, [key]: value }, filled: nextFilled };
    });
  }

  /** Read every chosen page and fill the form from what was found. */
  async function read(toRead: File[]) {
    abortRef.current?.abort();
    if (toRead.length === 0) {
      setScanState({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const current = () => abortRef.current === controller;
    setScanError(null);
    setScanState({ status: "reading", label: "Opening…", progress: 0 });
    try {
      const ai =
        aiSettings ?? (await getScanAiSettings().catch(() => undefined));
      const extracted = await extractRecord(toRead, {
        signal: controller.signal,
        useAi: !!ai?.enabled,
        onProgress: ({ label, progress }) => {
          if (current()) setScanState({ status: "reading", label, progress });
        },
      });
      if (!current()) return;
      const scan = draftFromExtraction(extracted, todayIso());
      // Don't propose duplicates of what the member already takes.
      scan.medicines = scan.medicines.map((m) =>
        tracked.has(m.medicine.toLowerCase()) ? { ...m, include: false } : m,
      );
      // Applied to the latest draft: typing during the read is kept.
      setForm((prev) => applyScanToDraft(prev.draft, scan, touchedRef.current));
      setScanState({ status: "done", scan, rawText: extracted.rawText });
    } catch (err) {
      if (!current()) return;
      // The files stay attached; the form just isn't filled.
      setScanState({ status: "idle" });
      if (!(err instanceof ScanAbortedError)) {
        setScanError(
          `${errorMessage(err, "Could not read the document.")} It will still be attached.`,
        );
      }
    } finally {
      if (current()) abortRef.current = null;
    }
  }

  /** Re-read every page after a change: the extraction covers them all. */
  function setDocuments(nextPages: File[], nextFiles: File[]) {
    setScanPages(nextPages);
    setFiles(nextFiles);
    if (nextPages.length + nextFiles.length === 0) {
      setForm((prev) => ({ ...prev, filled: new Set() }));
      setScanError(null);
    }
    void read([...nextPages, ...nextFiles]);
  }

  /** What gets attached: the camera pages as one PDF, then the uploads. */
  async function documentsToAttach(): Promise<File[]> {
    if (scanPages.length === 0) return files;
    const scan = await photosToPdf(
      scanPages,
      `Scan ${draft.recordDate || todayIso()}.pdf`,
    );
    return [scan, ...files];
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const error = wizardFormError(draft);
    if (error) {
      setFormError(error);
      return;
    }
    setFormError(null);
    setSubmitError(null);
    setSubmitting(true);
    try {
      const attachments = await documentsToAttach();
      if (scanState.status === "done") {
        // Approved scan: record + document + ticked labs and medicines.
        const outcome = await saveScannedRecord(
          memberId,
          scanDraftFromForm(draft, scanState.scan),
          attachments,
          providers,
        );
        await Promise.all([
          globalMutate(
            (key) =>
              (Array.isArray(key) && key.includes(memberId)) ||
              (typeof key === "string" && key.includes(memberId)),
          ),
          globalMutate("dashboard-today"),
          globalMutate("dashboard-summary"),
        ]);
        if (outcome.warnings.length) {
          setWarnings({ record: outcome.record, list: outcome.warnings });
          return;
        }
        onCreated(outcome.record, attachments.length);
        return;
      }
      const record = await createRecord(
        memberId,
        buildRecordPayload(draft, providers),
      );
      // Best-effort: prescriptions/lab reports attached at creation time. A
      // failure never loses the record — the detail page can re-upload.
      try {
        if (attachments.length > 0) {
          await uploadAttachments(memberId, record.id, attachments);
        }
      } catch {
        setSubmitError(
          "Record created, but the attachment upload failed — attach the files from the record page.",
        );
      }
      onCreated(record, attachments.length);
    } catch (err) {
      setSubmitError(errorMessage(err, "Could not create record."));
    } finally {
      setSubmitting(false);
    }
  }

  if (warnings) {
    return (
      <div className="space-y-3 rounded-xl border border-border bg-card p-5 shadow-sm">
        <p className="flex items-center gap-2 text-sm font-medium">
          <CheckCircle2 className="size-5 text-primary" aria-hidden />
          Record saved, with some problems:
        </p>
        <ul className="list-disc space-y-1 pl-6 text-sm text-danger">
          {warnings.list.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => onCreated(warnings.record, documentCount)}
            className="min-h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground"
          >
            Open record
          </button>
        </div>
      </div>
    );
  }

  const reading = scanState.status === "reading";
  const scanned = scanState.status === "done";
  const fieldClass = (field: ScanFilledField) =>
    cn(INPUT_CLASS, filled.has(field) && FILLED_CLASS);

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-xl border border-border bg-card p-5 shadow-sm"
      aria-label="New record form"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm font-medium">
          Type
          <select
            required
            value={draft.recordType ?? ""}
            onChange={(e) =>
              update(
                "recordType",
                (e.target.value || null) as WizardDraft["recordType"],
              )
            }
            className={fieldClass("recordType")}
          >
            <option value="" disabled>
              Select type…
            </option>
            {RECORD_TYPES.map((type) => (
              <option key={type} value={type}>
                {recordTypeMeta(type).label}
              </option>
            ))}
          </select>
        </label>

        {/* Document: read to fill the form, then attached. */}
        <div className="space-y-1.5 text-sm font-medium">
          <span id="wizard-document-label">Scan or upload document</span>
          <input
            ref={fileInputRef}
            id="wizard-attachments"
            type="file"
            multiple
            // Literal MIME types: WebKitGTK drops extension tokens.
            accept={SCAN_ACCEPT}
            className="sr-only"
            aria-labelledby="wizard-document-label"
            onChange={(e) => {
              setDocuments(scanPages, [
                ...files,
                ...Array.from(e.target.files ?? []),
              ]);
              e.target.value = "";
            }}
          />
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              setDocuments(
                [...scanPages, ...Array.from(e.target.files ?? [])],
                files,
              );
              e.target.value = "";
            }}
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => cameraRef.current?.click()}
              disabled={reading}
              className="flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-primary/40 bg-primary/10 px-3 font-medium text-primary transition-colors hover:bg-primary/15 disabled:opacity-60 md:hidden"
            >
              <Camera className="size-4" aria-hidden />
              {scanPages.length > 0 ? "Scan next page" : "Scan"}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={reading}
              className="flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-border px-3 font-medium transition-colors hover:bg-muted disabled:opacity-60"
            >
              <Upload className="size-4" aria-hidden />
              Upload
            </button>
          </div>
        </div>

        {(documentCount > 0 || scanError) && (
          <div className="space-y-2 sm:col-span-2">
            {documentCount > 0 && (
              <ul aria-label="Documents" className="flex flex-wrap gap-1.5">
                {scanPages.length > 0 && (
                  <li className="flex max-w-full items-center gap-1.5 rounded-full border border-primary/40 bg-primary/5 py-0.5 pl-2.5 pr-0.5 text-xs">
                    <ScanLine
                      className="size-3.5 shrink-0 text-primary"
                      aria-hidden
                    />
                    <span className="truncate">
                      Scan · {scanPages.length} page
                      {scanPages.length > 1 ? "s" : ""} (PDF)
                    </span>
                    <button
                      type="button"
                      onClick={() => setDocuments([], files)}
                      disabled={reading}
                      aria-label="Remove scan"
                      className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <X className="size-3.5" aria-hidden />
                    </button>
                  </li>
                )}
                {files.map((file, i) => (
                  <li
                    key={`${file.name}-${i}`}
                    className="flex max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/50 py-0.5 pl-2.5 pr-0.5 text-xs"
                  >
                    <FileText
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <span className="truncate">{file.name}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setDocuments(
                          scanPages,
                          files.filter((_, j) => j !== i),
                        )
                      }
                      disabled={reading}
                      aria-label={`Remove ${file.name}`}
                      className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <X className="size-3.5" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {scanState.status === "reading" && (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center gap-3 rounded-lg bg-primary/5 px-3 py-2"
              >
                <Loader2
                  className="size-4 shrink-0 animate-spin text-primary"
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{scanState.label}</p>
                  <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-[width]"
                      style={{
                        width: `${Math.round(scanState.progress * 100)}%`,
                      }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted"
                >
                  Skip reading
                </button>
              </div>
            )}
            {scanned && (
              <p
                role="status"
                className="flex items-start gap-2 text-xs text-muted-foreground"
              >
                <ScanLine
                  className="mt-px size-3.5 shrink-0 text-primary"
                  aria-hidden
                />
                {filled.size > 0
                  ? `Filled ${filled.size} field${filled.size > 1 ? "s" : ""} from the document (highlighted). Check them, then approve.`
                  : "Nothing new to fill from the document — the fields you typed are kept."}
              </p>
            )}
            {scanError && (
              <p
                role="alert"
                className="rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning-foreground"
              >
                {scanError}
              </p>
            )}
          </div>
        )}

        <label className="space-y-1.5 text-sm font-medium">
          Date
          <input
            type="date"
            required
            value={draft.recordDate}
            onChange={(e) => update("recordDate", e.target.value)}
            className={fieldClass("recordDate")}
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Doctor / Provider
          <input
            list="provider-options"
            placeholder="Optional"
            value={draft.providerName}
            onChange={(e) => update("providerName", e.target.value)}
            className={fieldClass("providerName")}
          />
          <datalist id="provider-options">
            {providers.map((provider) => (
              <option key={provider.id} value={provider.name} />
            ))}
          </datalist>
        </label>
        {(scanned || draft.facility) && (
          <label className="space-y-1.5 text-sm font-medium">
            Hospital / Lab
            <input
              placeholder="Optional"
              value={draft.facility}
              onChange={(e) => update("facility", e.target.value)}
              className={fieldClass("facility")}
            />
          </label>
        )}
        <label className="space-y-1.5 text-sm font-medium">
          Reason
          <input
            placeholder="e.g. follow-up, fever, routine check-up"
            value={draft.reason}
            onChange={(e) => update("reason", e.target.value)}
            className={fieldClass("reason")}
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Investigations
          <input
            placeholder="e.g. CBC, X-ray chest"
            value={draft.investigations}
            onChange={(e) => update("investigations", e.target.value)}
            className={fieldClass("investigations")}
          />
        </label>
        <label className="space-y-1.5 text-sm font-medium">
          Diagnosis
          <input
            placeholder="Optional"
            value={draft.diagnosis}
            onChange={(e) => update("diagnosis", e.target.value)}
            className={fieldClass("diagnosis")}
          />
        </label>
        <label className="block space-y-1.5 text-sm font-medium sm:col-span-2">
          Note
          <textarea
            rows={3}
            placeholder="Optional"
            value={draft.note}
            onChange={(e) => update("note", e.target.value)}
            className={fieldClass("note")}
          />
        </label>
      </div>

      {scanState.status === "done" && (
        <div className="mt-4 border-t border-border pt-4">
          <ScanReview
            hideRecordFields
            draft={scanState.scan}
            rawText={scanState.rawText}
            trackedMedicines={tracked}
            onChange={(scan) => setScanState({ ...scanState, scan })}
          />
        </div>
      )}

      {(formError || submitError) && (
        <p
          role="alert"
          className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          {formError ?? submitError}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        {scanned && <SaveSummary scan={scanState.scan} />}
        <button
          type="submit"
          disabled={submitting || reading || !canSubmit(draft)}
          className="flex min-h-10 items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {submitting ? (
            <Loader2 className="size-4 animate-spin" aria-hidden />
          ) : scanned ? (
            <CheckCircle2 className="size-4" aria-hidden />
          ) : null}
          {scanned ? "Approve & save" : "Create record"}
        </button>
      </div>
    </form>
  );
}

/** What "Approve & save" will create besides the record itself. */
function SaveSummary({ scan }: { scan: ScanDraft }) {
  const labs = scan.labs.filter((l) => l.include).length;
  const meds = scan.medicines.filter((m) => m.include).length;
  const parts = [
    "record + document",
    labs ? `${labs} lab result${labs > 1 ? "s" : ""}` : "",
    meds ? `${meds} medicine${meds > 1 ? "s" : ""}` : "",
  ].filter(Boolean);
  return (
    <p className="mr-auto text-xs text-muted-foreground">
      Saves: {parts.join(" · ")}
    </p>
  );
}
