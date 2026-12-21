import {
  Camera,
  CheckCircle2,
  FileText,
  FolderOpen,
  Loader2,
  Plus,
  ScanLine,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { listMedications } from "../../lib/api/medications";
import { getScanAiSettings } from "../../lib/api/scan-ai";
import { listMembers } from "../../lib/api/members";
import { listProviders } from "../../lib/api/providers";
import { extractRecord } from "../../lib/scan/extract";
import { SCAN_ACCEPT, ScanAbortedError } from "../../lib/scan/ocr";
import { photosToPdf } from "../../lib/scan/pdf";
import {
  draftFromExtraction,
  saveScannedRecord,
  type SaveOutcome,
  type ScanDraft,
} from "../../lib/scan/save";
import type { HealthRecord } from "../../lib/types/record";
import type { Member } from "../../lib/types/member";
import { INPUT_CLASS, cn, errorMessage, todayIso } from "../../lib/utils";
import { Modal } from "../shared/modal";
import { ScanReview } from "./scan-review";

type Phase =
  | { step: "pick" }
  | { step: "reading"; label: string; progress: number }
  | { step: "review"; draft: ScanDraft; rawText: string }
  | { step: "saving"; draft: ScanDraft; rawText: string }
  | { step: "done"; outcome: SaveOutcome };

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const isScannable = (file: File) =>
  file.type === "application/pdf" || file.type.startsWith("image/");

/**
 * Scan a medical record into a new record: photograph it (phone camera) or
 * choose / drop a photo or PDF, read it on-device, review every extracted
 * field, and only then save. Without `memberId` (e.g. from Home) it asks
 * whose record it is.
 */
export function ScanRecordModal({
  memberId: fixedMemberId,
  initialFiles = [],
  onClose,
  onSaved,
}: {
  memberId?: string;
  /** Files dropped on the page: reading starts straight away. */
  initialFiles?: File[];
  onClose: () => void;
  onSaved: (record: HealthRecord, memberId: string) => void;
}) {
  const [files, setFiles] = useState<File[]>(() =>
    initialFiles.filter(isScannable),
  );
  const [phase, setPhase] = useState<Phase>({ step: "pick" });
  const [error, setError] = useState<string | null>(
    initialFiles.some((f) => !isScannable(f))
      ? "Only photos (JPEG, PNG, WebP) and PDFs can be scanned."
      : null,
  );
  const abortRef = useRef<AbortController | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  // Camera pages are attached as one PDF; picked files as they are.
  const cameraFiles = useRef(new WeakSet<File>());
  const pickerRef = useRef<HTMLInputElement>(null);

  const { data: members = [] } = useSWR<Member[]>(
    fixedMemberId ? null : "/members",
    listMembers,
  );
  const [chosenMemberId, setChosenMemberId] = useState("");
  const memberId = fixedMemberId ?? (chosenMemberId || members[0]?.id || "");

  const { data: providers = [] } = useSWR("/providers", listProviders);
  const { data: aiSettings } = useSWR("/scan-ai/settings", getScanAiSettings);
  const { data: activeMeds } = useSWR(
    memberId ? ["medications", memberId] : null,
    () => listMedications(memberId),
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

  // Previews for photos; revoked when the file list changes or on close.
  const previews = useMemo(
    () =>
      files.map((file) =>
        file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      ),
    [files],
  );
  useEffect(
    () => () => previews.forEach((url) => url && URL.revokeObjectURL(url)),
    [previews],
  );

  async function read(toRead: File[]) {
    if (toRead.length === 0) return;
    setError(null);
    // A newer read (or the dialog closing) supersedes this one: once
    // aborted, it must not touch state the newer read owns.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const current = () => abortRef.current === controller;
    setPhase({ step: "reading", label: "Opening…", progress: 0 });
    try {
      // Dropped files can start reading before the settings load.
      const ai =
        aiSettings ?? (await getScanAiSettings().catch(() => undefined));
      if (!current()) return;
      const extracted = await extractRecord(toRead, {
        signal: controller.signal,
        useAi: !!ai?.enabled,
        onProgress: ({ label, progress }) => {
          if (current()) setPhase({ step: "reading", label, progress });
        },
      });
      if (!current() || controller.signal.aborted) return;
      const draft = draftFromExtraction(extracted, todayIso());
      // Don't propose duplicates of what the member already takes.
      draft.medicines = draft.medicines.map((m) =>
        tracked.has(m.medicine.toLowerCase()) ? { ...m, include: false } : m,
      );
      setPhase({ step: "review", draft, rawText: extracted.rawText });
    } catch (err) {
      if (!current()) return;
      setPhase({ step: "pick" });
      if (!(err instanceof ScanAbortedError)) {
        setError(errorMessage(err, "Could not read the document."));
      }
    } finally {
      if (current()) abortRef.current = null;
    }
  }

  // Dropped files skip the picker. The cleanup also cancels any in-flight
  // read when the dialog goes away (and, under StrictMode's mount/unmount/
  // mount, the first of the two reads — the second then runs normally).
  useEffect(() => {
    // Starting the read job from the dropped files is the point here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (files.length > 0) void read(files);
    return () => abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function addFiles(list: FileList | null, fromCamera = false) {
    const added = Array.from(list ?? []);
    if (fromCamera) added.forEach((f) => cameraFiles.current.add(f));
    const ok = added.filter(isScannable);
    if (ok.length < added.length) {
      setError("Only photos (JPEG, PNG, WebP) and PDFs can be scanned.");
    } else {
      setError(null);
    }
    setFiles((prev) => [...prev, ...ok]);
  }

  async function save(draft: ScanDraft, rawText: string) {
    if (!memberId) {
      setError("Choose whose record this is.");
      return;
    }
    if (!draft.recordDate) {
      setError("The record needs a date.");
      return;
    }
    setError(null);
    setPhase({ step: "saving", draft, rawText });
    try {
      const pages = files.filter((f) => cameraFiles.current.has(f));
      const attachments = pages.length
        ? [
            await photosToPdf(pages, `Scan ${draft.recordDate}.pdf`),
            ...files.filter((f) => !cameraFiles.current.has(f)),
          ]
        : files;
      const outcome = await saveScannedRecord(
        memberId,
        draft,
        attachments,
        providers,
      );
      // Refresh everything the new rows show up in.
      await Promise.all([
        globalMutate(
          (key) =>
            (Array.isArray(key) && key.includes(memberId)) ||
            (typeof key === "string" && key.includes(memberId)),
        ),
        globalMutate("dashboard-today"),
        globalMutate("dashboard-summary"),
      ]);
      if (outcome.warnings.length) setPhase({ step: "done", outcome });
      else onSaved(outcome.record, memberId);
    } catch (err) {
      setPhase({ step: "review", draft, rawText });
      setError(errorMessage(err, "Could not save the record."));
    }
  }

  const busy = phase.step === "reading" || phase.step === "saving";

  return (
    <Modal
      label="Scan medical record"
      onClose={() => {
        abortRef.current?.abort();
        onClose();
      }}
      align="top"
      // Edited extraction must not vanish on a stray backdrop tap.
      closeOnBackdrop={phase.step === "pick"}
      className="w-full max-w-3xl"
    >
      <div className="w-full max-w-3xl rounded-xl border border-border bg-card shadow-lg">
        <header className="flex items-center gap-2 border-b border-border px-4 py-3">
          <ScanLine className="size-5 text-primary" aria-hidden />
          <h2 className="text-base font-semibold">Scan medical record</h2>
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
            aria-label="Close"
            className="ml-auto flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="size-5" aria-hidden />
          </button>
        </header>

        <div className="space-y-4 p-4">
          {!fixedMemberId && phase.step !== "done" && (
            <label className="block max-w-xs space-y-1.5 text-sm font-medium">
              Member
              <select
                value={memberId}
                onChange={(e) => setChosenMemberId(e.target.value)}
                disabled={busy}
                className={INPUT_CLASS}
              >
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {phase.step === "pick" && (
            <>
              <p className="text-sm text-muted-foreground">
                Photograph a lab report, prescription or discharge summary — or
                choose a photo or PDF. It is read on this device; you check
                everything before it is saved.
              </p>
              {aiSettings?.enabled && (
                <p className="flex items-start gap-2 rounded-lg bg-primary/5 px-3 py-2 text-xs text-muted-foreground">
                  <Sparkles
                    className="mt-0.5 size-3.5 shrink-0 text-primary"
                    aria-hidden
                  />
                  <span>
                    AI reading is on: the text read from the document, and
                    photographed pages, go to {aiSettings.model} at{" "}
                    {hostOf(aiSettings.base_url)} to fill in the form.
                  </span>
                </p>
              )}
              <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                onChange={(e) => {
                  addFiles(e.target.files, true);
                  e.target.value = "";
                }}
              />
              <input
                ref={pickerRef}
                type="file"
                multiple
                // Literal MIME types: WebKitGTK drops extension tokens.
                accept={SCAN_ACCEPT}
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                onChange={(e) => {
                  addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => cameraRef.current?.click()}
                  className="flex min-h-14 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
                >
                  <Camera className="size-5" aria-hidden />
                  {files.length ? "Scan next page" : "Scan"}
                </button>
                <button
                  type="button"
                  onClick={() => pickerRef.current?.click()}
                  className="flex min-h-14 items-center justify-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold transition-colors hover:bg-muted"
                >
                  <FolderOpen className="size-5" aria-hidden />
                  Upload photo or PDF
                </button>
              </div>
              <p className="hidden text-center text-xs text-muted-foreground md:block">
                …or drop files anywhere on this window.
              </p>

              {files.length > 0 && (
                <div className="space-y-3">
                  <ul
                    aria-label="Pages to read"
                    className="flex gap-2 overflow-x-auto pb-1"
                  >
                    {files.map((file, i) => (
                      <li
                        key={`${file.name}-${i}`}
                        className="relative w-24 shrink-0"
                      >
                        {previews[i] ? (
                          <img
                            src={previews[i]!}
                            alt={`Page ${i + 1}`}
                            className="h-32 w-24 rounded-lg border border-border object-cover"
                          />
                        ) : (
                          <div className="flex h-32 w-24 flex-col items-center justify-center gap-1 rounded-lg border border-border bg-muted p-1 text-center">
                            <FileText
                              className="size-6 text-muted-foreground"
                              aria-hidden
                            />
                            <span className="line-clamp-2 break-all text-[10px] text-muted-foreground">
                              {file.name}
                            </span>
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setFiles((prev) => prev.filter((_, j) => j !== i))
                          }
                          aria-label={`Remove page ${i + 1}`}
                          className="absolute -right-1.5 -top-1.5 flex size-7 items-center justify-center rounded-full border border-border bg-card shadow-sm"
                        >
                          <X className="size-3.5" aria-hidden />
                        </button>
                      </li>
                    ))}
                    <li className="w-24 shrink-0">
                      <button
                        type="button"
                        onClick={() => cameraRef.current?.click()}
                        className="flex h-32 w-24 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border text-xs text-muted-foreground transition-colors hover:bg-muted"
                      >
                        <Plus className="size-5" aria-hidden />
                        Scan page
                      </button>
                    </li>
                  </ul>
                  <button
                    type="button"
                    onClick={() => void read(files)}
                    className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 sm:w-auto"
                  >
                    <ScanLine className="size-4" aria-hidden />
                    Read{" "}
                    {files.length > 1 ? `${files.length} pages` : "document"}
                  </button>
                </div>
              )}
            </>
          )}

          {phase.step === "reading" && (
            <div
              role="status"
              aria-live="polite"
              className="space-y-3 py-6 text-center"
            >
              <Loader2
                className="mx-auto size-6 animate-spin text-primary"
                aria-hidden
              />
              <p className="text-sm font-medium">{phase.label}</p>
              <div className="mx-auto h-1.5 max-w-xs overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-[width]"
                  style={{ width: `${Math.round(phase.progress * 100)}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Reading happens on this device. The first scan loads the
                text-recognition model (~3 MB).
              </p>
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="min-h-10 rounded-lg border border-border px-4 text-sm font-medium transition-colors hover:bg-muted"
              >
                Cancel
              </button>
            </div>
          )}

          {(phase.step === "review" || phase.step === "saving") && (
            <fieldset disabled={phase.step === "saving"} className="min-w-0">
              <legend className="sr-only">Review extracted data</legend>
              <ScanReview
                draft={phase.draft}
                rawText={phase.rawText}
                trackedMedicines={tracked}
                onChange={(draft) =>
                  setPhase({ step: "review", draft, rawText: phase.rawText })
                }
              />
            </fieldset>
          )}

          {phase.step === "done" && (
            <div className="space-y-3">
              <p className="flex items-center gap-2 text-sm font-medium">
                <CheckCircle2 className="size-5 text-primary" aria-hidden />
                Record saved, with some problems:
              </p>
              <ul className="list-disc space-y-1 pl-6 text-sm text-danger">
                {phase.outcome.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger"
            >
              {error}
            </p>
          )}
        </div>

        {(phase.step === "review" || phase.step === "saving") && (
          <footer className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t border-border bg-card/95 px-4 py-3 backdrop-blur">
            <SaveSummary draft={phase.draft} />
            <button
              type="button"
              onClick={() => setPhase({ step: "pick" })}
              disabled={phase.step === "saving"}
              className="min-h-10 rounded-lg border border-border px-4 text-sm font-medium transition-colors hover:bg-muted disabled:opacity-60"
            >
              Rescan
            </button>
            <button
              type="button"
              onClick={() => void save(phase.draft, phase.rawText)}
              disabled={phase.step === "saving" || !memberId}
              className="flex min-h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {phase.step === "saving" ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : (
                <CheckCircle2 className="size-4" aria-hidden />
              )}
              Approve &amp; save
            </button>
          </footer>
        )}

        {phase.step === "done" && (
          <footer className="flex justify-end border-t border-border px-4 py-3">
            <button
              type="button"
              onClick={() => onSaved(phase.outcome.record, memberId)}
              className="min-h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground"
            >
              Open record
            </button>
          </footer>
        )}
      </div>
    </Modal>
  );
}

function SaveSummary({ draft }: { draft: ScanDraft }) {
  const labs = draft.labs.filter((l) => l.include).length;
  const meds = draft.medicines.filter((m) => m.include).length;
  const parts = [
    "record",
    labs ? `${labs} lab result${labs > 1 ? "s" : ""}` : "",
    meds ? `${meds} medicine${meds > 1 ? "s" : ""}` : "",
  ].filter(Boolean);
  return (
    <p
      className={cn(
        "mr-auto text-xs text-muted-foreground",
        "basis-full sm:basis-auto",
      )}
    >
      Saves: {parts.join(" · ")}
    </p>
  );
}
