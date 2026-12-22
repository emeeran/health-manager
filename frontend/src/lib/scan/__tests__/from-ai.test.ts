import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiExtraction } from "../../api/scan-ai";
import { recordFromAi } from "../from-ai";

const AI: AiExtraction = {
  provider: "ollama",
  model: "qwen2.5",
  record: {
    kind: "lab_report",
    record_date: "2026-11-03",
    doctor_name: "Dr. Asha Rao",
    facility: "City Diagnostics",
    reason: null,
    diagnosis: null,
    investigations: null,
    advice: null,
    labs: [
      {
        test_name: "HbAlc",
        result: "7.1",
        units: "%",
        ref_range: "4.0 - 5.6",
        flag: null,
      },
      {
        test_name: "Haemoglobin",
        result: "11.2",
        units: "g/dL",
        ref_range: null,
        flag: "L",
      },
      {
        test_name: "HBsAg",
        result: "Negative",
        units: null,
        ref_range: null,
        flag: null,
      },
    ],
    medicines: [
      {
        medicine: "Dolo 650",
        dose_form: "tablet",
        dosage: "1 tab",
        frequency: null,
        slots: ["morning", "dinner"],
        timing: "after food",
        duration_days: 5,
        prn: false,
      },
    ],
  },
};

afterEach(() => vi.useRealTimers());

describe("recordFromAi", () => {
  it("maps a lab report into the review draft shape", () => {
    const rec = recordFromAi(AI, "text", { engine: "ocr", confidence: 80 });
    expect(rec.kind).toBe("lab_report");
    expect(rec.recordType).toBe("lab_test");
    expect(rec.recordDate).toBe("2026-11-03");
    expect(rec.ai).toEqual({ provider: "ollama", model: "qwen2.5" });
    expect(rec.confidence).toBe(80);
    // Lab reports carry no medicines; investigations come from the tests.
    expect(rec.medicines).toEqual([]);
    expect(rec.investigations).toBe("HbA1c, Haemoglobin, HBsAg");
    const [a1c, hb, hbsag] = rec.labs;
    expect(a1c).toMatchObject({
      include: true,
      test_name: "HbA1c",
      result: "7.1",
      value_num: 7.1,
      ref_value: "4.0 - 5.6",
      flag: "high",
    });
    expect(hb).toMatchObject({ value_num: 11.2, flag: "low" });
    expect(hbsag).toMatchObject({ result: "Negative" });
    expect(hbsag).not.toHaveProperty("value_num");
    expect(hbsag).not.toHaveProperty("flag");
  });

  it("maps prescriptions and leaves lab rows unticked", () => {
    const rec = recordFromAi(
      { ...AI, record: { ...AI.record, kind: "prescription" } },
      "text",
      { engine: "pdf-text" },
    );
    expect(rec.recordType).toBe("doctor_visit");
    expect(rec.labs.every((l) => !l.include)).toBe(true);
    expect(rec.medicines[0]).toMatchObject({
      include: true,
      dose_form: "Tab",
      medicine: "Dolo 650",
      slots: ["morning", "dinner"],
      timing: "After food",
      duration_days: 5,
    });
  });

  it("drops future dates and clears slots for as-needed medicines", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-01T12:00:00Z"));
    const rec = recordFromAi(
      {
        ...AI,
        record: {
          ...AI.record,
          kind: "prescription",
          medicines: [{ ...AI.record.medicines[0]!, prn: true }],
        },
      },
      "text",
      { engine: "ocr" },
    );
    expect(rec.recordDate).toBeUndefined();
    expect(rec.medicines[0]).toMatchObject({ prn: true, slots: [] });
  });

  it("fills dose times the AI left empty from the rules, by medicine name", () => {
    const empty = { ...AI.record.medicines[0]!, slots: [] };
    const rec = recordFromAi(
      {
        ...AI,
        record: {
          ...AI.record,
          kind: "prescription",
          medicines: [
            { ...empty, medicine: "Tab Dolo 650" },
            { ...empty, medicine: "Pantop 40" },
            { ...empty, medicine: "Zincovit" },
            { ...empty, medicine: "Cetzine 10", prn: true },
          ],
        },
      },
      [
        "Rx",
        "1) Tab Dolo 650 1-0-1 x 5 days after food",
        "2) Tab. Pantop 40mg 1-0-0 before food",
        "3) Tab Cetzine 10 0-0-1",
      ].join("\n"),
      { engine: "ocr" },
    );
    expect(rec.medicines.map((m) => m.slots)).toEqual([
      ["morning", "dinner"],
      ["morning"],
      [], // not in the text
      [], // as needed: no schedule
    ]);
  });

  it("decodes the schedule as written, which wins over the model's slots", () => {
    const med = { ...AI.record.medicines[0]!, slots: [] as string[] };
    const rec = recordFromAi(
      {
        ...AI,
        record: {
          ...AI.record,
          kind: "prescription",
          medicines: [
            { ...med, medicine: "Dolo 650", frequency: "1-0-1" },
            // Wrong slots from the model; "BD" is morning and dinner.
            { ...med, medicine: "Pantop 40", frequency: "BD", slots: ["noon"] },
            { ...med, medicine: "Cetzine", frequency: "SOS" },
            { ...med, medicine: "Zincovit", frequency: "as told" },
          ],
        },
      },
      "",
      { engine: "ocr" },
    );
    expect(rec.medicines.map((m) => [m.slots, !!m.prn])).toEqual([
      [["morning", "dinner"], false],
      [["morning", "dinner"], false],
      [[], true],
      [[], false],
    ]);
  });
});
