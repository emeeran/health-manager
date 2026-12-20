import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../ocr", async (orig) => ({
  ...(await orig<typeof import("../ocr")>()),
  readDocuments: vi.fn(async () => ({
    text: "City Lab\nDate: 03/11/2026\nHbA1c 7.1 % 4.0 - 5.6\nCreatinine 0.9 mg/dL 0.6 - 1.1",
    engine: "pdf-text",
  })),
}));

import { extractRecord } from "../extract";

function respond(status: number, body: unknown) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe("extractRecord", () => {
  it("uses only the on-device rules when AI is off", async () => {
    const fetchMock = respond(200, {});
    vi.stubGlobal("fetch", fetchMock);
    const rec = await extractRecord([new File(["x"], "a.pdf")]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rec.ai).toBeUndefined();
    expect(rec.labs.map((l) => l.test_name)).toEqual(["HbA1c", "Creatinine"]);
  });

  it("sends the text to the AI endpoint when on", async () => {
    const fetchMock = respond(200, {
      provider: "anthropic",
      model: "claude-opus-5-5",
      record: {
        kind: "lab_report",
        record_date: "2026-11-03",
        doctor_name: null,
        facility: "City Lab",
        reason: null,
        diagnosis: null,
        investigations: null,
        advice: null,
        labs: [
          {
            test_name: "HbA1c",
            result: "7.1",
            units: "%",
            ref_range: "4.0 - 5.6",
            flag: "H",
          },
        ],
        medicines: [],
      },
    });
    vi.stubGlobal("fetch", fetchMock);
    const rec = await extractRecord([new File(["x"], "a.pdf")], {
      useAi: true,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toMatch(/\/scan-ai\/extract$/);
    expect(JSON.parse(String(init.body)).text).toContain("HbA1c 7.1");
    expect(rec.ai?.model).toBe("claude-opus-5-5");
    expect(rec.labs).toHaveLength(1);
    expect(rec.facility).toBe("City Lab");
  });

  it("falls back to the rules with the reason when the provider fails", async () => {
    vi.stubGlobal(
      "fetch",
      respond(502, { detail: "Could not connect to the provider" }),
    );
    const rec = await extractRecord([new File(["x"], "a.pdf")], {
      useAi: true,
    });
    expect(rec.ai).toBeUndefined();
    expect(rec.aiError).toBe("Could not connect to the provider");
    expect(rec.labs.map((l) => l.test_name)).toEqual(["HbA1c", "Creatinine"]);
  });
});
