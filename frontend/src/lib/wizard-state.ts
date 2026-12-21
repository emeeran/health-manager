/**
 * Pure state helpers for the single-page new-record form. Kept out of the
 * component so validation and payload assembly are unit-testable.
 */

import type { ScanDraft } from "./scan/save";
import type { RecordCreate, RecordType } from "./types/record";
import { todayIso } from "./utils";

export interface WizardDraft {
  recordType: RecordType | null;
  recordDate: string;
  providerName: string;
  reason: string;
  investigations: string;
  diagnosis: string;
  note: string;
  /** Hospital / lab; filled by a scan (stored in clinical_data). */
  facility: string;
}

const LAST_DOCTOR_KEY = "health-manager:last-doctor-name";

/** Doctor name used on the previous record creation, if any. */
export function lastDoctorName(): string {
  try {
    return localStorage.getItem(LAST_DOCTOR_KEY) ?? "";
  } catch {
    return "";
  }
}

function rememberDoctorName(name: string) {
  try {
    if (name) localStorage.setItem(LAST_DOCTOR_KEY, name);
  } catch {
    // Storage unavailable (private mode) — prefill is best-effort.
  }
}

export function initialWizardDraft(): WizardDraft {
  return {
    recordType: null,
    recordDate: todayIso(),
    providerName: lastDoctorName(),
    reason: "",
    investigations: "",
    diagnosis: "",
    note: "",
    facility: "",
  };
}

/** Form-level validation: only type and date are required. */
export function wizardFormError(draft: WizardDraft): string | null {
  if (!draft.recordType) return "Please select a record type.";
  if (!draft.recordDate) return "Record date is required.";
  return null;
}

export function canSubmit(draft: WizardDraft): boolean {
  return wizardFormError(draft) === null;
}

/** Provider name → the matching directory provider's id, if any. */
export function matchProviderId(
  providerName: string,
  providers: { id: string; name: string }[],
): string | undefined {
  const needle = providerName.trim().toLowerCase();
  if (!needle) return undefined;
  return providers.find((p) => p.name.toLowerCase() === needle)?.id;
}

/** Assemble the API payload from the draft; empty optional fields omitted.
 * The visit's "reason" leads the stored summary (it IS the summary for a
 * plain visit); the note, when also filled, follows it. */
export function buildRecordPayload(
  draft: WizardDraft,
  providers: { id: string; name: string }[] = [],
): RecordCreate {
  if (!draft.recordType) throw new Error("Record type is required.");
  if (!draft.recordDate) throw new Error("Record date is required.");
  const summary = [draft.reason.trim(), draft.note.trim()]
    .filter(Boolean)
    .join("\n");
  const providerName = draft.providerName.trim();
  if (providerName) rememberDoctorName(providerName);
  const providerId = matchProviderId(providerName, providers);
  return {
    record_type: draft.recordType,
    record_date: draft.recordDate,
    ...(draft.diagnosis ? { diagnosis: draft.diagnosis } : {}),
    ...(draft.investigations ? { investigations: draft.investigations } : {}),
    ...(summary ? { summary } : {}),
    ...(providerName ? { doctor_name: providerName } : {}),
    ...(providerId ? { provider_id: providerId } : {}),
    ...(draft.facility.trim()
      ? { clinical_data: { facility: draft.facility.trim() } }
      : {}),
  };
}

/** Form fields a scan can fill, and where each comes from in the scan. */
const SCAN_FIELDS = {
  recordType: "recordType",
  recordDate: "recordDate",
  providerName: "doctorName",
  facility: "facility",
  reason: "reason",
  investigations: "investigations",
  diagnosis: "diagnosis",
  note: "note",
} as const satisfies Partial<Record<keyof WizardDraft, keyof ScanDraft>>;

export type ScanFilledField = keyof typeof SCAN_FIELDS;

/**
 * Fill the form from a scan. Fields the user typed in (`touched`) are never
 * overwritten; everything else takes the scan's value when it found one.
 * Returns the new draft and which fields the scan filled (for highlighting).
 */
export function applyScanToDraft(
  draft: WizardDraft,
  scan: ScanDraft,
  touched: ReadonlySet<keyof WizardDraft>,
): { draft: WizardDraft; filled: Set<ScanFilledField> } {
  const next = { ...draft };
  const filled = new Set<ScanFilledField>();
  for (const [field, source] of Object.entries(SCAN_FIELDS) as [
    ScanFilledField,
    keyof ScanDraft,
  ][]) {
    const value = scan[source];
    if (touched.has(field) || typeof value !== "string" || !value.trim())
      continue;
    (next as Record<ScanFilledField, unknown>)[field] = value;
    filled.add(field);
  }
  return { draft: next, filled };
}

/** The approved form, as the scan saver's draft: the form's fields (as the
 * user left them) plus the scan's lab and medicine rows. */
export function scanDraftFromForm(
  draft: WizardDraft,
  scan: ScanDraft,
): ScanDraft {
  if (!draft.recordType) throw new Error("Record type is required.");
  return {
    ...scan,
    recordType: draft.recordType,
    recordDate: draft.recordDate,
    doctorName: draft.providerName,
    facility: draft.facility,
    reason: draft.reason,
    investigations: draft.investigations,
    diagnosis: draft.diagnosis,
    note: draft.note,
  };
}
