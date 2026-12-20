/**
 * Approve-and-save for a reviewed scan. Payload builders are pure (unit
 * tested); `saveScannedRecord` runs them against the existing endpoints —
 * no new API, so the Python and Rust backends need nothing extra.
 *
 * Order: the record first (so nothing below is ever orphaned), then the
 * original document as an attachment, lab rows and medicines. A failure
 * after the record exists is reported, never rolled back: the record page
 * can redo any of those steps.
 */

import { uploadAttachments } from "../api/attachments";
import { createLab } from "../api/labs";
import { createMedication } from "../api/medications";
import { createRecord } from "../api/records";
import type { LabCreate } from "../types/lab";
import type { MedicationCreate } from "../types/medication";
import type { HealthRecord, RecordCreate, RecordType } from "../types/record";
import { matchProviderId } from "../wizard-state";
import type { ExtractedLab, ExtractedMedicine, ExtractedRecord } from "./types";

/** The review form's state: the extraction, as edited by the user. */
export interface ScanDraft {
  recordType: RecordType;
  recordDate: string;
  doctorName: string;
  facility: string;
  reason: string;
  diagnosis: string;
  investigations: string;
  note: string;
  labs: ExtractedLab[];
  medicines: ExtractedMedicine[];
  engine: ExtractedRecord["engine"];
  confidence?: number;
  ai?: ExtractedRecord["ai"];
  aiError?: string;
}

export function draftFromExtraction(
  extracted: ExtractedRecord,
  fallbackDate: string,
): ScanDraft {
  return {
    recordType: extracted.recordType,
    recordDate: extracted.recordDate ?? fallbackDate,
    doctorName: extracted.doctorName ?? "",
    facility: extracted.facility ?? "",
    reason: extracted.reason ?? "",
    diagnosis: extracted.diagnosis ?? "",
    investigations: extracted.investigations ?? "",
    note: extracted.advice ?? "",
    labs: extracted.labs,
    medicines: extracted.medicines,
    engine: extracted.engine,
    ...(extracted.confidence !== undefined
      ? { confidence: extracted.confidence }
      : {}),
    ...(extracted.ai ? { ai: extracted.ai } : {}),
    ...(extracted.aiError ? { aiError: extracted.aiError } : {}),
  };
}

const included = <T extends { include: boolean }>(rows: T[]) =>
  rows.filter((row) => row.include);

function medicineLine(med: ExtractedMedicine): string {
  return [
    med.dose_form,
    med.medicine,
    med.dosage,
    med.prn ? "as needed" : med.slots.join(", "),
    med.timing,
    med.duration_days ? `${med.duration_days} days` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function buildRecordCreate(
  draft: ScanDraft,
  providers: { id: string; name: string }[] = [],
): RecordCreate {
  const meds = included(draft.medicines).filter((m) => m.medicine.trim());
  const labs = included(draft.labs).filter((l) => l.test_name.trim());
  const summary = [draft.reason.trim(), draft.note.trim()]
    .filter(Boolean)
    .join("\n");
  const doctor = draft.doctorName.trim();
  const providerId = matchProviderId(doctor, providers);
  const clinical: Record<string, unknown> = {
    source: draft.engine === "pdf-text" ? "pdf" : "scan",
    // Which model proposed the fields (the user still approved them).
    ...(draft.ai ? { read_by: `${draft.ai.provider}:${draft.ai.model}` } : {}),
    ...(draft.facility.trim() ? { facility: draft.facility.trim() } : {}),
    // Same shape the record page's "track these medicines" reads.
    ...(meds.length
      ? {
          medications: meds.map((m) => ({
            name: m.medicine.trim(),
            ...(m.dosage ? { dosage: m.dosage } : {}),
            ...(m.timing ? { timing: m.timing } : {}),
            ...(m.duration_days ? { duration_days: m.duration_days } : {}),
          })),
        }
      : {}),
    ...(labs.length
      ? {
          labs: labs.map((l) => ({
            test_name: l.test_name.trim(),
            result: l.result,
            ...(l.units ? { units: l.units } : {}),
            ...(l.ref_value ? { ref_value: l.ref_value } : {}),
          })),
        }
      : {}),
  };
  return {
    record_type: draft.recordType,
    record_date: draft.recordDate,
    ...(draft.diagnosis.trim() ? { diagnosis: draft.diagnosis.trim() } : {}),
    ...(draft.investigations.trim()
      ? { investigations: draft.investigations.trim() }
      : {}),
    ...(meds.length
      ? { prescription_text: meds.map(medicineLine).join("\n") }
      : {}),
    ...(summary ? { summary } : {}),
    ...(doctor ? { doctor_name: doctor } : {}),
    ...(providerId ? { provider_id: providerId } : {}),
    clinical_data: clinical,
  };
}

export function buildLabCreates(draft: ScanDraft): LabCreate[] {
  return included(draft.labs)
    .filter((lab) => lab.test_name.trim() && lab.result.trim())
    .map((lab) => ({
      test_name: lab.test_name.trim(),
      result: lab.result.trim(),
      ...(lab.value_num !== undefined ? { value_num: lab.value_num } : {}),
      ...(lab.units?.trim() ? { units: lab.units.trim() } : {}),
      ...(lab.ref_value?.trim() ? { ref_value: lab.ref_value.trim() } : {}),
      ...(lab.flag ? { flag: lab.flag } : {}),
      record_date: draft.recordDate,
    }));
}

export function buildMedicationCreates(
  draft: ScanDraft,
  recordId: string,
): MedicationCreate[] {
  return included(draft.medicines)
    .filter((med) => med.medicine.trim())
    .map((med) => ({
      medicine: med.medicine.trim(),
      record_id: recordId,
      ...(med.dose_form ? { dose_form: med.dose_form } : {}),
      ...(med.dosage?.trim() ? { dosage: med.dosage.trim() } : {}),
      ...(med.timing ? { timing: med.timing } : {}),
      ...(med.duration_days ? { duration_days: med.duration_days } : {}),
      start_date: draft.recordDate,
      schedule_type: med.prn ? "prn" : "daily",
      // No slots read → let the server apply its default daily slot.
      ...(!med.prn && med.slots.length ? { slots: med.slots } : {}),
      ...(draft.doctorName.trim()
        ? { provider_name: draft.doctorName.trim() }
        : {}),
    }));
}

export interface SaveOutcome {
  record: HealthRecord;
  labsSaved: number;
  medicinesSaved: number;
  /** Steps that failed after the record was created. */
  warnings: string[];
}

export async function saveScannedRecord(
  memberId: string,
  draft: ScanDraft,
  files: File[],
  providers: { id: string; name: string }[] = [],
): Promise<SaveOutcome> {
  const record = await createRecord(
    memberId,
    buildRecordCreate(draft, providers),
  );
  const warnings: string[] = [];

  if (files.length) {
    try {
      await uploadAttachments(memberId, record.id, files);
    } catch {
      warnings.push(
        "The scanned document could not be attached — attach it from the record page.",
      );
    }
  }

  let labsSaved = 0;
  for (const lab of buildLabCreates(draft)) {
    try {
      await createLab(memberId, lab);
      labsSaved++;
    } catch {
      warnings.push(`Lab result "${lab.test_name}" was not saved.`);
    }
  }

  let medicinesSaved = 0;
  for (const med of buildMedicationCreates(draft, record.id)) {
    try {
      await createMedication(memberId, med);
      medicinesSaved++;
    } catch {
      warnings.push(`Medicine "${med.medicine}" was not added.`);
    }
  }

  return { record, labsSaved, medicinesSaved, warnings };
}
