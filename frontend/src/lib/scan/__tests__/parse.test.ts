import { describe, expect, it } from "vitest";
import {
  findDates,
  findDoctor,
  parseLabLine,
  parseMedicineLine,
  parseRecordText,
  pickRecordDate,
} from "../parse";

const LAB_REPORT = `
CITY DIAGNOSTICS & LABORATORY
12, Anna Salai, Chennai
Patient Name : Mrs. Asha Raman      Age/Sex : 46 Y / F
DOB: 02/05/1980
Ref. By : Dr. K. Srinivasan MBBS MD
Collected On : 14/03/2026 08:10     Reported On : 15-Mar-2026 11:42
HAEMATOLOGY
Test Name           Result   Units        Biological Ref. Interval
Haemoglobin          11.2 L  g/dL         12.0 - 15.0
Total WBC Count      7800    cells/cumm   4000 - 11000
Platelet Count       2.6     lakhs/cumm   1.5 - 4.5
BIOCHEMISTRY
Fasting Blood Sugar  132     mg/dL        70 - 100
HbA1c                7.1     %            4.0 - 5.6
Serum Creatinine     0.9     mg/dL        0.6 - 1.1
LDL Cholesterol      162 H   mg/dL        < 100
Urine Sugar          Nil
HBsAg                Non Reactive
Page 1 of 2
`;

const PRESCRIPTION = `
Sunrise Clinic
Dr. Meena Iyer, MBBS, MD (Gen Med)
Reg No 45678
Date: 03/12/2026
Name: Vikram Raman   Age: 52
C/O: fever, body ache x 3 days
Dx: Viral fever
Rx
1. Tab. Dolo 650 mg  1-0-1  x 5 days  after food
2. Cap Pantop 40mg   1-0-0  before food x 5 days
3. Syp. Ascoril LS 10 ml TDS x 5 days
4. Tab Cetirizine 10 mg
   0-0-1 for 3 days
5. Tab Paracetamol 500 mg SOS
Advice: plenty of fluids, review after 5 days
`;

const DISCHARGE = `
GOVERNMENT GENERAL HOSPITAL
DISCHARGE SUMMARY
Date of Admission: 01/11/2026     Date of Discharge: 06/11/2026
Treating Doctor: Dr. R. Kumar
Chief Complaints: chest pain on exertion for 2 weeks
Final Diagnosis: Unstable angina; Type 2 diabetes mellitus
Investigations: ECG, 2D Echo, Coronary angiogram
Course in Hospital: managed conservatively
Discharge Medications:
Tab Ecosprin 75 mg 0-1-0 after food
Tab Atorvastatin 40 mg HS
Tab Metformin 500 mg BD
Advice on discharge: low salt diet, walk 30 min daily
Follow up: cardiology OPD after 2 weeks
`;

describe("dates", () => {
  it("reads day-first numeric, ISO and month-name dates", () => {
    expect(findDates("14/03/2026")).toEqual(["2026-03-14"]);
    expect(findDates("2026-03-14")).toEqual(["2026-03-14"]);
    expect(findDates("15-Mar-2026")).toEqual(["2026-03-15"]);
    expect(findDates("March 5, 2026")).toEqual(["2026-03-05"]);
    expect(findDates("3rd June 26")).toEqual(["2026-06-03"]);
  });

  it("falls back to month-first only when day-first is impossible", () => {
    expect(findDates("12/25/2026")).toEqual(["2026-12-25"]);
    expect(findDates("31/02/2026")).toEqual([]);
  });

  it("prefers the report date and never picks a birth date", () => {
    const today = new Date("2026-12-21T00:00:00Z");
    expect(
      pickRecordDate(
        "DOB: 02/05/1980\nCollected On: 14/03/2026\nReported On: 15/03/2026",
        today,
      ),
    ).toBe("2026-03-15");
    expect(pickRecordDate("DOB 02/05/1980", today)).toBeUndefined();
  });

  it("ignores dates in the future", () => {
    const today = new Date("2026-12-21T00:00:00Z");
    expect(pickRecordDate("Date: 01/01/2027\nVisit 20/12/2026", today)).toBe(
      "2026-12-20",
    );
  });
});

describe("doctor", () => {
  it("strips degrees from a labelled or Dr.-prefixed name", () => {
    expect(findDoctor("Ref. By : Dr. K. Srinivasan MBBS MD")).toBe(
      "Dr. K. Srinivasan",
    );
    expect(findDoctor("Dr. Meena Iyer, MBBS, MD")).toBe("Dr. Meena Iyer");
    expect(findDoctor("Referred by: SELF")).toBeUndefined();
  });
});

describe("lab lines", () => {
  it("reads value, flag, units and range", () => {
    expect(parseLabLine("Haemoglobin 11.2 L g/dL 12.0 - 15.0")).toMatchObject({
      test_name: "Haemoglobin",
      result: "11.2",
      value_num: 11.2,
      units: "g/dL",
      ref_value: "12.0 - 15.0",
      flag: "low",
    });
  });

  it("derives the flag from the range when unmarked", () => {
    expect(
      parseLabLine("Fasting Blood Sugar 132 mg/dL 70 - 100"),
    ).toMatchObject({
      flag: "high",
    });
    expect(parseLabLine("Serum Creatinine 0.9 mg/dL 0.6 - 1.1")).toMatchObject({
      flag: "normal",
    });
  });

  it("reads qualitative results", () => {
    expect(parseLabLine("HBsAg Non Reactive")).toMatchObject({
      test_name: "HBsAg",
      result: "Non Reactive",
    });
  });

  it("skips demographics, vitals and bare numbers", () => {
    expect(parseLabLine("Age 46")).toBeNull();
    expect(parseLabLine("BP 130/80 mmHg")).toBeNull();
    expect(parseLabLine("Page 1 of 2")).toBeNull();
    expect(parseLabLine("Room 204")).toBeNull();
  });
});

describe("medicine lines", () => {
  it("reads form, name, strength, 1-0-1 slots, duration and food", () => {
    expect(
      parseMedicineLine("1. Tab. Dolo 650 mg 1-0-1 x 5 days after food"),
    ).toMatchObject({
      dose_form: "Tab",
      medicine: "Dolo",
      dosage: "650 mg",
      slots: ["morning", "dinner"],
      duration_days: 5,
      timing: "After food",
    });
  });

  it("maps Latin frequencies and SOS", () => {
    expect(parseMedicineLine("Tab Metformin 500 mg BD")?.slots).toEqual([
      "morning",
      "dinner",
    ]);
    expect(parseMedicineLine("Tab Atorvastatin 40 mg HS")?.slots).toEqual([
      "bedtime",
    ]);
    expect(parseMedicineLine("Tab Paracetamol 500 mg SOS")).toMatchObject({
      prn: true,
      slots: [],
    });
  });

  it("takes instructions from a wrapped next line", () => {
    expect(
      parseMedicineLine("Tab Cetirizine 10 mg", "0-0-1 for 3 days"),
    ).toMatchObject({ slots: ["dinner"], duration_days: 3 });
  });

  it("needs a form word outside an Rx section", () => {
    expect(parseMedicineLine("Haemoglobin 11.2 g/dL")).toBeNull();
  });
});

describe("parseRecordText", () => {
  it("reads a lab report", () => {
    const r = parseRecordText(LAB_REPORT);
    expect(r.kind).toBe("lab_report");
    expect(r.recordType).toBe("lab_test");
    expect(r.recordDate).toBe("2026-03-15");
    expect(r.doctorName).toBe("Dr. K. Srinivasan");
    expect(r.facility).toMatch(/CITY DIAGNOSTICS/);
    expect(r.medicines).toEqual([]);
    const names = r.labs.map((l) => l.test_name);
    expect(names).toEqual([
      "Haemoglobin",
      "Total WBC Count",
      "Platelet Count",
      "Fasting Blood Sugar",
      "HbA1c",
      "Serum Creatinine",
      "LDL Cholesterol",
      "Urine Sugar",
      "HBsAg",
    ]);
    expect(r.labs.every((l) => l.include)).toBe(true);
    expect(r.labs.find((l) => l.test_name === "LDL Cholesterol")).toMatchObject(
      {
        flag: "high",
        ref_value: "< 100",
      },
    );
    expect(r.investigations).toMatch(/^Haemoglobin, Total WBC Count/);
  });

  it("reads a prescription", () => {
    const r = parseRecordText(PRESCRIPTION);
    expect(r.kind).toBe("prescription");
    expect(r.recordType).toBe("doctor_visit");
    expect(r.recordDate).toBe("2026-12-03");
    expect(r.doctorName).toBe("Dr. Meena Iyer");
    expect(r.reason).toBe("fever, body ache x 3 days");
    expect(r.diagnosis).toBe("Viral fever");
    expect(r.advice).toMatch(/plenty of fluids/);
    expect(r.medicines.map((m) => m.medicine)).toEqual([
      "Dolo",
      "Pantop",
      "Ascoril LS",
      "Cetirizine",
      "Paracetamol",
    ]);
    expect(r.medicines[1]).toMatchObject({
      dose_form: "Cap",
      dosage: "40mg",
      slots: ["morning"],
      timing: "Before food",
    });
    expect(r.medicines[2]).toMatchObject({
      dose_form: "Syp",
      dosage: "10 ml",
      slots: ["morning", "noon", "dinner"],
    });
  });

  it("reads a discharge summary", () => {
    const r = parseRecordText(DISCHARGE);
    expect(r.kind).toBe("visit_note");
    expect(r.recordDate).toBe("2026-11-06");
    expect(r.doctorName).toBe("Dr. R. Kumar");
    expect(r.facility).toBe("GOVERNMENT GENERAL HOSPITAL");
    expect(r.reason).toMatch(/chest pain/);
    expect(r.diagnosis).toMatch(/Unstable angina/);
    expect(r.investigations).toMatch(/ECG/);
    expect(r.advice).toMatch(/low salt diet[\s\S]*cardiology OPD/);
    expect(r.medicines.map((m) => [m.medicine, m.slots])).toEqual([
      ["Ecosprin", ["noon"]],
      ["Atorvastatin", ["bedtime"]],
      ["Metformin", ["morning", "dinner"]],
    ]);
  });

  it("recognises an eye check-up", () => {
    const r = parseRecordText(
      "Eye Clinic\nVisual acuity 6/6\nIOP normal\nDiagnosis: refractive error\nAdvice: spectacles",
    );
    expect(r.recordType).toBe("eye_checkup");
  });

  it("copes with empty or junk text", () => {
    const r = parseRecordText("~~ ;; ..\n");
    expect(r.labs).toEqual([]);
    expect(r.medicines).toEqual([]);
    expect(r.kind).toBe("visit_note");
  });
});

describe("OCR misreads", () => {
  it("restores well-known test names", () => {
    expect(parseLabLine("HbAlc 7.1 % 4.0 - 5.6")?.test_name).toBe("HbA1c");
    expect(parseLabLine("Hb AIc 7.1 % 4.0 - 5.6")?.test_name).toBe("HbA1c");
    expect(parseLabLine("Vitamin Bl2 250 pg/mL 200 - 900")?.test_name).toBe(
      "Vitamin B12",
    );
    expect(parseLabLine("SG0T 30 U/L 5 - 40")?.test_name).toBe("SGOT");
  });
});

describe("decimal restoration", () => {
  it("restores a dropped decimal point in the value", () => {
    const lab = parseLabLine("HbA1c 71 % 4.0 - 5.6");
    expect(lab).toMatchObject({ result: "7.1", value_num: 7.1, flag: "high" });
    expect(lab?.warning).toMatch(/decimal point restored/);
  });

  it("restores dropped decimal points in the range", () => {
    expect(parseLabLine("HbA1c 7.1 % 40-56")).toMatchObject({
      ref_value: "4 - 5.6",
      flag: "high",
      warning: expect.stringMatching(/Range read as 40-56/),
    });
    expect(parseLabLine("Serum Creatinine 0.9 mg/dL 06-11")).toMatchObject({
      ref_value: "0.6 - 1.1",
      flag: "normal",
    });
  });

  it("does not flag against a range it cannot reconcile", () => {
    const lab = parseLabLine("Haemoglobin 1.2 g/dL 12.0-15.0");
    expect(lab?.flag).toBeUndefined();
    expect(lab?.warning).toMatch(/don't match/);
  });

  it("keeps a flag the report itself printed", () => {
    expect(parseLabLine("Haemoglobin 1.2L g/dL 12.0-15.0")?.flag).toBe("low");
  });

  it("leaves plausible values alone", () => {
    for (const line of [
      "Fasting Blood Sugar 132 mg/dL 70 - 100",
      "Platelets 250 x10^3/uL 150 - 450",
      "Haemoglobin 11.2 L g/dL 12.0 - 15.0",
    ]) {
      expect(parseLabLine(line)?.warning).toBeUndefined();
    }
  });
});
