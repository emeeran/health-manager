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
  decodeFrequency,
  parseMedicines,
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

/** A medicine's brand word, lower-cased: "Tab. Dolo 650" → "dolo". */
function nameKey(name: string): string | undefined {
  return name
    .toLowerCase()
    .replace(/^(?:\d+[.)]\s*)?(?:tab|cap|inj|syp|syr)[a-z]*\.?\s*/, "")
    .match(/[a-z]{3,}/)?.[0];
}

/**
 * Dose times the on-device rules read from the text, by medicine. Models
 * (small local ones especially) often skip "1-0-1"-style schedules that
 * the rules decode reliably from printed text.
 */
function ruleSlots(text: string): Map<string, MedicationSlot[]> {
  const found = new Map<string, MedicationSlot[]>();
  for (const med of parseMedicines(text, true)) {
    const key = nameKey(med.medicine);
    if (key && med.slots.length && !found.has(key)) found.set(key, med.slots);
  }
  return found;
}

function medicineFrom(
  med: AiExtraction["record"]["medicines"][number],
  fallbackSlots: Map<string, MedicationSlot[]>,
): ExtractedMedicine {
  let slots = MEDICATION_SLOTS.filter((s) =>
    med.slots.includes(s),
  ) as MedicationSlot[];
  // Models copy "1-0-1" reliably but often turn it into the wrong slots
  // (or none): the schedule as written wins when the rules can decode it,
  // then the model's slots, then the rules' own reading of the OCR text.
  const written = med.frequency ? decodeFrequency(med.frequency) : null;
  const prn = med.prn || !!written?.prn;
  if (written?.slots.length) slots = written.slots;
  if (!slots.length && !prn) {
    const key = nameKey(med.medicine);
    slots = (key && fallbackSlots.get(key)) || [];
  }
  const timing = TIMINGS.find(
    (t) => t.toLowerCase() === med.timing?.trim().toLowerCase(),
  );
  return {
    key: nextKey("med"),
    include: true,
    ...(med.dose_form ? { dose_form: formOf(med.dose_form) } : {}),
    medicine: med.medicine.slice(0, 200),
    ...(med.dosage ? { dosage: med.dosage.slice(0, 100) } : {}),
    slots: prn ? [] : slots,
    ...(timing ? { timing } : {}),
    ...(med.duration_days ? { duration_days: med.duration_days } : {}),
    ...(prn ? { prn: true } : {}),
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
  const fallbackSlots = isLab ? new Map() : ruleSlots(text);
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
    medicines: isLab
      ? []
      : record.medicines.map((med) => medicineFrom(med, fallbackSlots)),
    rawText: text,
    engine: meta.engine,
    ...(meta.confidence !== undefined ? { confidence: meta.confidence } : {}),
    ai: { provider: ai.provider, model: ai.model },
  };
}
