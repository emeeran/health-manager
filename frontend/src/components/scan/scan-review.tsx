import {
  AlertTriangle,
  FlaskConical,
  Pill,
  Plus,
  ScrollText,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import { recordTypeMeta } from "../../lib/record-types";
import type { ScanDraft } from "../../lib/scan/save";
import type { ExtractedLab, ExtractedMedicine } from "../../lib/scan/types";
import { LAB_FLAGS } from "../../lib/types/lab";
import {
  DOSE_FORMS,
  MEDICATION_SLOTS,
  SLOT_LABELS,
  type MedicationSlot,
} from "../../lib/types/medication";
import { RECORD_TYPES } from "../../lib/types/record";
import { INPUT_CLASS, cn } from "../../lib/utils";

const SMALL_INPUT =
  "w-full min-w-0 rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring";

/** Confidence below this gets a "check every field" warning. */
const LOW_CONFIDENCE = 65;

let rowSeq = 0;
const newKey = (prefix: string) => `${prefix}-new-${++rowSeq}`;

/**
 * The approval step: every extracted value is an editable field, every lab
 * and medicine row can be unticked or removed, and nothing is saved until
 * the caller's "Approve & save". Lays out as one column on phones.
 */
export function ScanReview({
  draft,
  onChange,
  rawText,
  trackedMedicines,
  hideRecordFields = false,
}: {
  draft: ScanDraft;
  onChange: (draft: ScanDraft) => void;
  rawText: string;
  /** Lower-cased names of the member's active medicines. */
  trackedMedicines: Set<string>;
  /** The record fields live in the caller's form (the new-record form):
   * show only the banners, lab and medicine rows and the read text. */
  hideRecordFields?: boolean;
}) {
  const set = <K extends keyof ScanDraft>(key: K, value: ScanDraft[K]) =>
    onChange({ ...draft, [key]: value });

  const updateLab = (key: string, patch: Partial<ExtractedLab>) =>
    set(
      "labs",
      draft.labs.map((lab) => (lab.key === key ? { ...lab, ...patch } : lab)),
    );
  const updateMed = (key: string, patch: Partial<ExtractedMedicine>) =>
    set(
      "medicines",
      draft.medicines.map((med) =>
        med.key === key ? { ...med, ...patch } : med,
      ),
    );

  const lowConfidence =
    draft.confidence !== undefined && draft.confidence < LOW_CONFIDENCE;
  const nothingFound =
    draft.labs.length === 0 &&
    draft.medicines.length === 0 &&
    !draft.diagnosis &&
    !draft.reason;

  return (
    <div className="space-y-5">
      {draft.ai && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm"
        >
          <Sparkles
            className="mt-0.5 size-4 shrink-0 text-primary"
            aria-hidden
          />
          <span>
            Filled in by AI ({draft.ai.model}). AI can misread too — check every
            field before saving.
          </span>
        </p>
      )}
      {draft.aiError && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-foreground"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            AI reading didn’t work ({draft.aiError}), so the fields were filled
            on this device instead.
          </span>
        </p>
      )}
      {(lowConfidence || nothingFound) && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-foreground"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {nothingFound
            ? "Little could be read from this document. Fill in what you need, or retake the photo in better light, flat and straight-on."
            : `The text was hard to read (${draft.confidence}% confidence). Check every field before saving.`}
          {!draft.ai &&
            " Handwriting can only be read with AI reading, which a household admin can turn on in Settings."}
        </p>
      )}

      {!hideRecordFields && (
        <section aria-label="Record details" className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Type">
              <select
                value={draft.recordType}
                onChange={(e) =>
                  set("recordType", e.target.value as ScanDraft["recordType"])
                }
                className={INPUT_CLASS}
              >
                {RECORD_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {recordTypeMeta(type).label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Date">
              <input
                type="date"
                required
                value={draft.recordDate}
                onChange={(e) => set("recordDate", e.target.value)}
                className={INPUT_CLASS}
              />
            </Field>
            <Field label="Doctor / Provider">
              <input
                value={draft.doctorName}
                onChange={(e) => set("doctorName", e.target.value)}
                placeholder="Not found — optional"
                className={INPUT_CLASS}
              />
            </Field>
            <Field label="Hospital / Lab">
              <input
                value={draft.facility}
                onChange={(e) => set("facility", e.target.value)}
                placeholder="Not found — optional"
                className={INPUT_CLASS}
              />
            </Field>
            <Field label="Reason / Complaints">
              <input
                value={draft.reason}
                onChange={(e) => set("reason", e.target.value)}
                placeholder="Optional"
                className={INPUT_CLASS}
              />
            </Field>
            <Field label="Diagnosis">
              <input
                value={draft.diagnosis}
                onChange={(e) => set("diagnosis", e.target.value)}
                placeholder="Optional"
                className={INPUT_CLASS}
              />
            </Field>
            <Field label="Investigations" wide>
              <input
                value={draft.investigations}
                onChange={(e) => set("investigations", e.target.value)}
                placeholder="Optional"
                className={INPUT_CLASS}
              />
            </Field>
            <Field label="Advice / Notes" wide>
              <textarea
                rows={2}
                value={draft.note}
                onChange={(e) => set("note", e.target.value)}
                placeholder="Optional"
                className={INPUT_CLASS}
              />
            </Field>
          </div>
        </section>
      )}

      <RowsSection
        icon={<FlaskConical className="size-4 text-primary" aria-hidden />}
        title="Lab results"
        count={draft.labs.filter((l) => l.include).length}
        total={draft.labs.length}
        hint={
          draft.labs.length > 0 && draft.labs.every((l) => !l.include)
            ? "Found number-and-unit lines on a non-lab document — tick the ones that are lab results."
            : undefined
        }
        onAdd={() =>
          set("labs", [
            ...draft.labs,
            { key: newKey("lab"), include: true, test_name: "", result: "" },
          ])
        }
        addLabel="Add lab result"
      >
        {draft.labs.map((lab) => (
          <li
            key={lab.key}
            className={cn(
              "grid grid-cols-[auto_1fr_auto] items-start gap-2 rounded-lg border border-border p-2",
              !lab.include && "opacity-60",
            )}
          >
            <input
              type="checkbox"
              checked={lab.include}
              onChange={(e) =>
                updateLab(lab.key, { include: e.target.checked })
              }
              aria-label={`Save ${lab.test_name || "this lab result"}`}
              className="mt-2 size-4 accent-[var(--color-primary)]"
            />
            <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_1fr_1.4fr_auto]">
              <input
                aria-label="Test name"
                value={lab.test_name}
                onChange={(e) =>
                  updateLab(lab.key, { test_name: e.target.value })
                }
                placeholder="Test"
                className={cn(
                  SMALL_INPUT,
                  "col-span-2 font-medium sm:col-span-1",
                )}
              />
              <input
                aria-label={`${lab.test_name || "Test"} result`}
                value={lab.result}
                onChange={(e) => {
                  const result = e.target.value;
                  const n = Number.parseFloat(result.replace(",", "."));
                  updateLab(lab.key, {
                    result,
                    warning: undefined, // the user has checked it
                    value_num:
                      /^\s*-?\d+([.,]\d+)?\s*$/.test(result) &&
                      Number.isFinite(n)
                        ? n
                        : undefined,
                  });
                }}
                placeholder="Result"
                className={SMALL_INPUT}
              />
              <input
                aria-label={`${lab.test_name || "Test"} units`}
                value={lab.units ?? ""}
                onChange={(e) => updateLab(lab.key, { units: e.target.value })}
                placeholder="Units"
                className={SMALL_INPUT}
              />
              <input
                aria-label={`${lab.test_name || "Test"} reference range`}
                value={lab.ref_value ?? ""}
                onChange={(e) =>
                  updateLab(lab.key, { ref_value: e.target.value })
                }
                placeholder="Ref. range"
                className={SMALL_INPUT}
              />
              <select
                aria-label={`${lab.test_name || "Test"} flag`}
                value={lab.flag ?? ""}
                onChange={(e) =>
                  updateLab(lab.key, {
                    flag: (e.target.value || undefined) as ExtractedLab["flag"],
                  })
                }
                className={cn(
                  SMALL_INPUT,
                  lab.flag === "high" || lab.flag === "low"
                    ? "font-medium text-danger"
                    : "",
                )}
              >
                <option value="">—</option>
                {LAB_FLAGS.map((flag) => (
                  <option key={flag} value={flag}>
                    {flag}
                  </option>
                ))}
              </select>
            </div>
            <RemoveButton
              label={`Remove ${lab.test_name || "lab result"}`}
              onClick={() =>
                set(
                  "labs",
                  draft.labs.filter((l) => l.key !== lab.key),
                )
              }
            />
            {lab.warning && (
              <p className="col-span-3 flex items-center gap-1.5 pl-6 text-xs font-medium text-warning-foreground">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                {lab.warning}
              </p>
            )}
          </li>
        ))}
      </RowsSection>

      <RowsSection
        icon={<Pill className="size-4 text-primary" aria-hidden />}
        title="Medicines"
        count={draft.medicines.filter((m) => m.include).length}
        total={draft.medicines.length}
        hint={
          draft.medicines.length > 0
            ? "Ticked medicines are added to the medicine schedule."
            : undefined
        }
        onAdd={() =>
          set("medicines", [
            ...draft.medicines,
            {
              key: newKey("med"),
              include: true,
              medicine: "",
              dose_form: "Tab",
              slots: [],
            },
          ])
        }
        addLabel="Add medicine"
      >
        {draft.medicines.map((med) => {
          const tracked = trackedMedicines.has(
            med.medicine.trim().toLowerCase(),
          );
          return (
            <li
              key={med.key}
              className={cn(
                "grid grid-cols-[auto_1fr_auto] items-start gap-2 rounded-lg border border-border p-2",
                !med.include && "opacity-60",
              )}
            >
              <input
                type="checkbox"
                checked={med.include}
                onChange={(e) =>
                  updateMed(med.key, { include: e.target.checked })
                }
                aria-label={`Add ${med.medicine || "this medicine"} to the schedule`}
                className="mt-2 size-4 accent-[var(--color-primary)]"
              />
              <div className="min-w-0 space-y-2">
                <div className="grid grid-cols-[5.5rem_1fr] gap-2 sm:grid-cols-[5.5rem_2fr_1fr_1fr]">
                  <select
                    aria-label="Form"
                    value={med.dose_form ?? "Other"}
                    onChange={(e) =>
                      updateMed(med.key, { dose_form: e.target.value })
                    }
                    className={SMALL_INPUT}
                  >
                    {DOSE_FORMS.map((form) => (
                      <option key={form} value={form}>
                        {form}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="Medicine name"
                    value={med.medicine}
                    onChange={(e) =>
                      updateMed(med.key, { medicine: e.target.value })
                    }
                    placeholder="Medicine"
                    className={cn(SMALL_INPUT, "font-medium")}
                  />
                  <input
                    aria-label={`${med.medicine || "Medicine"} strength`}
                    value={med.dosage ?? ""}
                    onChange={(e) =>
                      updateMed(med.key, { dosage: e.target.value })
                    }
                    placeholder="Strength"
                    className={SMALL_INPUT}
                  />
                  <span className="relative block">
                    <input
                      aria-label={`${med.medicine || "Medicine"} days`}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={365}
                      value={med.duration_days ?? ""}
                      onChange={(e) =>
                        updateMed(med.key, {
                          duration_days: e.target.value
                            ? Math.max(1, Math.round(+e.target.value))
                            : undefined,
                        })
                      }
                      placeholder="Days"
                      className={cn(SMALL_INPUT, "pr-11")}
                    />
                    <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-xs text-muted-foreground">
                      days
                    </span>
                  </span>
                </div>
                <div
                  role="group"
                  aria-label={`${med.medicine || "Medicine"} dose times`}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {MEDICATION_SLOTS.map((slot) => (
                    <SlotChip
                      key={slot}
                      slot={slot}
                      on={!med.prn && med.slots.includes(slot)}
                      disabled={!!med.prn}
                      onToggle={() =>
                        updateMed(med.key, {
                          slots: med.slots.includes(slot)
                            ? med.slots.filter((s) => s !== slot)
                            : MEDICATION_SLOTS.filter(
                                (s) => s === slot || med.slots.includes(s),
                              ),
                        })
                      }
                    />
                  ))}
                  <label className="ml-1 flex min-h-8 items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={!!med.prn}
                      onChange={(e) =>
                        updateMed(med.key, { prn: e.target.checked })
                      }
                      className="accent-[var(--color-primary)]"
                    />
                    As needed
                  </label>
                  <select
                    aria-label={`${med.medicine || "Medicine"} food`}
                    value={med.timing ?? ""}
                    onChange={(e) =>
                      updateMed(med.key, {
                        timing: e.target.value || undefined,
                      })
                    }
                    className="min-h-8 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="">Food: —</option>
                    <option>Before food</option>
                    <option>After food</option>
                    <option>With food</option>
                  </select>
                </div>
                {tracked && (
                  <p className="text-xs text-muted-foreground">
                    Already in this member&apos;s schedule
                    {med.include ? " — untick to avoid a duplicate." : "."}
                  </p>
                )}
              </div>
              <RemoveButton
                label={`Remove ${med.medicine || "medicine"}`}
                onClick={() =>
                  set(
                    "medicines",
                    draft.medicines.filter((m) => m.key !== med.key),
                  )
                }
              />
            </li>
          );
        })}
      </RowsSection>

      <details className="rounded-lg border border-border">
        <summary className="flex min-h-10 cursor-pointer items-center gap-2 px-3 text-sm font-medium text-muted-foreground">
          <ScrollText className="size-4" aria-hidden />
          Text read from the document
          {draft.confidence !== undefined && (
            <span className="ml-auto text-xs tabular-nums">
              {draft.confidence}% confidence
            </span>
          )}
        </summary>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap border-t border-border px-3 py-2 text-xs">
          {rawText || "(no text found)"}
        </pre>
      </details>
    </div>
  );
}

function Field({
  label,
  wide,
  children,
}: {
  label: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        "block space-y-1.5 text-sm font-medium",
        wide && "sm:col-span-2",
      )}
    >
      {label}
      {children}
    </label>
  );
}

function RowsSection({
  icon,
  title,
  count,
  total,
  hint,
  onAdd,
  addLabel,
  children,
}: {
  icon: ReactNode;
  title: string;
  count: number;
  total: number;
  hint?: string;
  onAdd: () => void;
  addLabel: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          {icon}
          {title}
          <span className="rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums text-muted-foreground">
            {total === count ? total : `${count} of ${total}`}
          </span>
        </h3>
        <button
          type="button"
          onClick={onAdd}
          className="flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
        >
          <Plus className="size-3.5" aria-hidden />
          {addLabel}
        </button>
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {total > 0 && <ul className="space-y-2">{children}</ul>}
    </section>
  );
}

function SlotChip({
  slot,
  on,
  disabled,
  onToggle,
}: {
  slot: MedicationSlot;
  on: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        "min-h-8 rounded-full border px-2.5 text-xs font-medium transition-colors disabled:opacity-40",
        on
          ? "border-primary bg-primary/15 text-primary"
          : "border-border text-muted-foreground hover:bg-muted",
      )}
    >
      {SLOT_LABELS[slot]}
    </button>
  );
}

function RemoveButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-danger/10 hover:text-danger"
    >
      <Trash2 className="size-4" aria-hidden />
    </button>
  );
}
