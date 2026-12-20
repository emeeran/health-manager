/**
 * Turn the AI provider's answer (already validated by the backend) into the
 * same reviewable draft the on-device rules produce, so the review screen
 * and approve-before-save flow stay identical.
 */

import type { AiExtraction } from "../api/scan-ai";
import { computeFlag, type LabFlag } from "../types/lab";
import { MEDICATION_SLOTS, type MedicationSlot } from "../types/medication";
import {
  canonicalTestName,
  formOf,
  nextKey,
  normalizeText,
  recordTypeFor,
} from "./parse";
import type { ExtractedLab, ExtractedMedicine, ExtractedRecord } from "./types";

const NUMBER = /^-?\d+(?:\.\d+)?$/;
const RANGE = /^\s*(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s*$/i;
const TIMINGS = ["Before food", "After food", "With food"];

function labFrom(
  lab: AiExtraction["record"]["labs"][number],
  include: boolean,
): ExtractedLab {
  const value = NUMBER.test(lab.result) ? Number(lab.result) : undefined;
  const range = lab.ref_range ? RANGE.exec(lab.ref_range) : null;
  let flag: LabFlag | undefined =
    lab.flag === "H" ? "high" : lab.flag === "L" ? "low" : undefined;
  if (!flag && value !== undefined && range) {
    flag = computeFlag(value, +range[1]!, +range[2]!) ?? "normal";
  }
  return {
    key: nextKey("lab"),
    include,
    test_name: canonicalTestName(lab.test_name).slice(0, 200),
    result: lab.result.slice(0, 200),
    ...(value !== undefined ? { value_num: value } : {}),
    ...(lab.units ? { units: lab.units.slice(0, 50) } : {}),
    ...(lab.ref_range ? { ref_value: lab.ref_range.slice(0, 100) } : {}),
    ...(flag ? { flag } : {}),
  };
}

function medicineFrom(
  med: AiExtraction["record"]["medicines"][number],
): ExtractedMedicine {
  const slots = MEDICATION_SLOTS.filter((s) =>
    med.slots.includes(s),
  ) as MedicationSlot[];
  const timing = TIMINGS.find(
    (t) => t.toLowerCase() === med.timing?.trim().toLowerCase(),
  );
  return {
    key: nextKey("med"),
    include: true,
    ...(med.dose_form ? { dose_form: formOf(med.dose_form) } : {}),
    medicine: med.medicine.slice(0, 200),
    ...(med.dosage ? { dosage: med.dosage.slice(0, 100) } : {}),
    slots: med.prn ? [] : slots,
    ...(timing ? { timing } : {}),
    ...(med.duration_days ? { duration_days: med.duration_days } : {}),
    ...(med.prn ? { prn: true } : {}),
  };
}

export function recordFromAi(
  ai: AiExtraction,
  rawText: string,
  meta: Pick<ExtractedRecord, "engine" | "confidence">,
): ExtractedRecord {
  const { record } = ai;
  const text = normalizeText(rawText);
  const isLab = record.kind === "lab_report";
  const labs = record.labs.map((lab) => labFrom(lab, isLab));
  const today = new Date().toISOString().slice(0, 10);
  return {
    kind: record.kind,
    recordType: recordTypeFor(record.kind, text),
    // A future date is a misread, not a visit.
    ...(record.record_date && record.record_date <= today
      ? { recordDate: record.record_date }
      : {}),
    ...(record.doctor_name
      ? { doctorName: record.doctor_name.slice(0, 200) }
      : {}),
    ...(record.facility ? { facility: record.facility.slice(0, 200) } : {}),
    ...(record.reason ? { reason: record.reason.slice(0, 300) } : {}),
    ...(record.diagnosis ? { diagnosis: record.diagnosis.slice(0, 300) } : {}),
    ...(record.investigations
      ? { investigations: record.investigations.slice(0, 300) }
      : isLab && labs.length
        ? {
            investigations: labs
              .slice(0, 12)
              .map((l) => l.test_name)
              .join(", "),
          }
        : {}),
    ...(record.advice ? { advice: record.advice.slice(0, 1000) } : {}),
    labs,
    medicines: isLab ? [] : record.medicines.map(medicineFrom),
    rawText: text,
    engine: meta.engine,
    ...(meta.confidence !== undefined ? { confidence: meta.confidence } : {}),
    ai: { provider: ai.provider, model: ai.model },
  };
}
