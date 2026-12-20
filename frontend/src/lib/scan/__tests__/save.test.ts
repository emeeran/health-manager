import { describe, expect, it } from "vitest";
import { parseRecordText } from "../parse";
import {
  buildLabCreates,
  buildMedicationCreates,
  buildRecordCreate,
  draftFromExtraction,
  type ScanDraft,
} from "../save";

function prescriptionDraft(): ScanDraft {
  return draftFromExtraction(
    parseRecordText(
      [
        "Dr. Meena Iyer MBBS",
        "Date: 03/12/2026",
        "Dx: Viral fever",
        "C/O: fever",
        "Tab Dolo 650 mg 1-0-1 x 5 days after food",
        "Tab Paracetamol 500 mg SOS",
        "Advice: fluids",
      ].join("\n"),
    ),
    "2026-12-21",
  );
}

describe("scan save payloads", () => {
  it("falls back to the given date when none was read", () => {
    const draft = draftFromExtraction(
      parseRecordText("nothing here"),
      "2026-12-21",
    );
    expect(draft.recordDate).toBe("2026-12-21");
  });

  it("builds the record with summary, provider match and clinical data", () => {
    const draft = prescriptionDraft();
    const payload = buildRecordCreate(draft, [
      { id: "p1", name: "Dr. Meena Iyer" },
    ]);
    expect(payload).toMatchObject({
      record_type: "doctor_visit",
      record_date: "2026-12-03",
      diagnosis: "Viral fever",
      summary: "fever\nfluids",
      doctor_name: "Dr. Meena Iyer",
      provider_id: "p1",
    });
    expect(payload.prescription_text).toContain("Tab · Dolo · 650 mg");
    // Same shape the record page's "track these medicines" reads.
    expect(payload.clinical_data?.medications).toEqual([
      {
        name: "Dolo",
        dosage: "650 mg",
        timing: "After food",
        duration_days: 5,
      },
      { name: "Paracetamol", dosage: "500 mg" },
    ]);
  });

  it("leaves out unticked and blank rows", () => {
    const draft = prescriptionDraft();
    draft.medicines[1].include = false;
    draft.medicines.push({
      key: "x",
      include: true,
      medicine: "  ",
      slots: [],
    });
    const meds = buildMedicationCreates(draft, "rec1");
    expect(meds).toHaveLength(1);
    expect(meds[0]).toEqual({
      medicine: "Dolo",
      record_id: "rec1",
      dose_form: "Tab",
      dosage: "650 mg",
      timing: "After food",
      duration_days: 5,
      start_date: "2026-12-03",
      schedule_type: "daily",
      slots: ["morning", "dinner"],
      provider_name: "Dr. Meena Iyer",
    });
  });

  it("makes as-needed medicines PRN without slots", () => {
    const meds = buildMedicationCreates(prescriptionDraft(), "rec1");
    expect(meds[1]).toMatchObject({
      medicine: "Paracetamol",
      schedule_type: "prn",
    });
    expect(meds[1]).not.toHaveProperty("slots");
  });

  it("dates lab rows with the record date", () => {
    const draft = draftFromExtraction(
      parseRecordText(
        "Lab Report\nReported On: 15/03/2026\nTest Result Units Reference Range\nHbA1c 7.1 % 4.0 - 5.6\nHaemoglobin 11.2 L g/dL 12 - 15",
      ),
      "2026-12-21",
    );
    expect(buildLabCreates(draft)).toEqual([
      {
        test_name: "HbA1c",
        result: "7.1",
        value_num: 7.1,
        units: "%",
        ref_value: "4.0 - 5.6",
        flag: "high",
        record_date: "2026-03-15",
      },
      {
        test_name: "Haemoglobin",
        result: "11.2",
        value_num: 11.2,
        units: "g/dL",
        ref_value: "12 - 15",
        flag: "low",
        record_date: "2026-03-15",
      },
    ]);
  });
});
