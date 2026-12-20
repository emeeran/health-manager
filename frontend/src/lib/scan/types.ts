/**
 * Scan-to-record: what extraction proposes. Nothing here is saved until the
 * user reviews and approves it (see save.ts). Every field is optional
 * because OCR of a phone photo can miss anything.
 */

import type { LabFlag } from "../types/lab";
import type { MedicationSlot } from "../types/medication";
import type { RecordType } from "../types/record";

/** What the document looks like it is, judged from its text. */
export type DocumentKind = "lab_report" | "prescription" | "visit_note";

export interface ExtractedLab {
  /** Stable row key for the review list (not sent to the API). */
  key: string;
  include: boolean;
  test_name: string;
  result: string;
  value_num?: number;
  units?: string;
  ref_value?: string;
  flag?: LabFlag;
  /** Why this row needs a closer look (e.g. a decimal point was restored). */
  warning?: string;
}

export interface ExtractedMedicine {
  key: string;
  include: boolean;
  /** Tab | Cap | Inj | Syp | Cream | Drops | Inhaler | Other. */
  dose_form?: string;
  medicine: string;
  dosage?: string;
  slots: MedicationSlot[];
  /** Food relation and other free-text timing, e.g. "After food". */
  timing?: string;
  duration_days?: number;
  /** As-needed (SOS / PRN) instead of a daily schedule. */
  prn?: boolean;
}

export interface ExtractedRecord {
  kind: DocumentKind;
  recordType: RecordType;
  recordDate?: string;
  doctorName?: string;
  facility?: string;
  reason?: string;
  diagnosis?: string;
  investigations?: string;
  advice?: string;
  labs: ExtractedLab[];
  medicines: ExtractedMedicine[];
  /** The text the fields were read from, for the "show text" disclosure. */
  rawText: string;
  /** Mean OCR confidence 0–100, when the text came from OCR. */
  confidence?: number;
  /** Which engine read the document's text. */
  engine: "ocr" | "pdf-text";
  /** Set when an AI model (Settings → Household) structured the text. */
  ai?: { provider: string; model: string };
  /** Why AI reading was skipped; the on-device rules filled the form. */
  aiError?: string;
}
