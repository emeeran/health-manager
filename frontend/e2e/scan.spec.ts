import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { API, api, createMember, freshSession } from "./helpers";

// Real on-device OCR (tesseract.js WASM) runs in these tests.
test.describe.configure({ timeout: 120_000 });

const LAB_REPORT_HTML = `
<div style="font: 20px/1.6 Arial, sans-serif; padding: 40px; width: 900px; background: #fff; color: #000">
  <div style="font-size: 28px; font-weight: bold">CITY DIAGNOSTICS LABORATORY</div>
  <div>Patient Name: Asha Raman &nbsp;&nbsp; Age: 46</div>
  <div>Ref. By: Dr. K. Srinivasan</div>
  <div>Reported On: 15/03/2026</div>
  <table style="margin-top: 20px; border-collapse: collapse; font-size: 22px">
    <tr><th align="left" width="340">Test Name</th><th align="left" width="140">Result</th><th align="left" width="160">Units</th><th align="left">Reference Range</th></tr>
    <tr><td>Haemoglobin</td><td>11.2 L</td><td>g/dL</td><td>12.0 - 15.0</td></tr>
    <tr><td>HbA1c</td><td>7.1</td><td>%</td><td>4.0 - 5.6</td></tr>
    <tr><td>Serum Creatinine</td><td>0.9</td><td>mg/dL</td><td>0.6 - 1.1</td></tr>
  </table>
</div>`;

const PRESCRIPTION_HTML = `
<div style="font: 16px/1.6 Arial, sans-serif; padding: 30px">
  <h2>Sunrise Clinic</h2>
  <div>Dr. Meena Iyer, MBBS, MD</div>
  <div>Date: 03/12/2026</div>
  <div>C/O: fever, body ache</div>
  <div>Dx: Viral fever</div>
  <div>Rx</div>
  <div>1. Tab. Dolo 650 mg 1-0-1 x 5 days after food</div>
  <div>2. Cap Pantop 40 mg 1-0-0 before food x 5 days</div>
  <div>Advice: plenty of fluids</div>
</div>`;

async function renderPng(browser: Browser, html: string): Promise<Buffer> {
  // 2× ≈ the text size of a phone photo of a printed page.
  const page = await browser.newPage({
    viewport: { width: 980, height: 600 },
    deviceScaleFactor: 2,
  });
  await page.setContent(html);
  const png = await page.locator("div").first().screenshot();
  await page.close();
  return png;
}

async function renderPdf(browser: Browser, html: string): Promise<Buffer> {
  const page = await browser.newPage();
  await page.setContent(html);
  const pdf = await page.pdf({ format: "A5" });
  await page.close();
  return pdf;
}

/** Simulate a desktop drag-and-drop of a file onto the page. */
async function dropFile(
  page: Page,
  file: { name: string; mimeType: string; buffer: Buffer },
) {
  await page.evaluate(
    ({ name, mimeType, b64 }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name, { type: mimeType }));
      for (const type of ["dragenter", "dragover", "drop"]) {
        document.body.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
          }),
        );
      }
    },
    {
      name: file.name,
      mimeType: file.mimeType,
      b64: file.buffer.toString("base64"),
    },
  );
}

test("scan a lab report photo: review, approve, labs saved", async ({
  page,
  browser,
}) => {
  const session = await freshSession(page, `e2e-scan-lab-${Date.now()}`);
  const memberId = await createMember(session, "Scan Patient");
  const png = await renderPng(browser, LAB_REPORT_HTML);

  await page.goto(`/members/${memberId}`);
  await page.getByRole("button", { name: "Scan record" }).click();
  const dialog = page.getByRole("dialog", { name: "Scan medical record" });
  await dialog.locator('input[type="file"][multiple]').setInputFiles({
    name: "report.png",
    mimeType: "image/png",
    buffer: png,
  });
  await dialog.getByRole("button", { name: "Read document" }).click();

  const labs = dialog.getByRole("region", { name: "Lab results" });
  await expect(labs).toBeVisible({ timeout: 90_000 });
  await expect(dialog.getByLabel("Type")).toHaveValue("lab_test");
  await expect(dialog.getByLabel("Date")).toHaveValue("2026-03-15");
  await expect(dialog.getByLabel("Doctor / Provider")).toHaveValue(
    "Dr. K. Srinivasan",
  );
  await expect(labs.getByLabel("HbA1c result")).toHaveValue("7.1");
  await expect(labs.getByLabel("Haemoglobin flag")).toHaveValue("low");

  // Nothing is saved before approval.
  const before = await api<unknown[]>(
    session,
    `${API}/members/${memberId}/labs`,
  );
  expect(before.body).toHaveLength(0);

  await dialog.getByRole("button", { name: /Approve & save/ }).click();
  await expect(page).toHaveURL(new RegExp(`/members/${memberId}/records/`), {
    timeout: 15_000,
  });

  const saved = await api<{ test_name: string; value_num: number | null }[]>(
    session,
    `${API}/members/${memberId}/labs`,
  );
  expect(saved.body.map((l) => [l.test_name, l.value_num]).sort()).toEqual([
    ["Haemoglobin", 11.2],
    ["HbA1c", 7.1],
    ["Serum Creatinine", 0.9],
  ]);
});

test("new record form: a photo beside Type fills the form; saved on approval", async ({
  page,
  browser,
}) => {
  const session = await freshSession(page, `e2e-scan-form-${Date.now()}`);
  const memberId = await createMember(session, "Form Scan Patient");
  const png = await renderPng(browser, PRESCRIPTION_HTML);

  await page.goto(`/members/${memberId}`);
  await page.getByRole("button", { name: "New record" }).click();
  const form = page
    .getByRole("dialog", { name: "New record" })
    .getByRole("form", { name: "New record form" });
  // Typed before scanning: the scan must not overwrite it.
  await form.getByLabel("Reason").fill("Typed reason");
  await form.getByLabel("Scan or upload document").setInputFiles({
    name: "prescription.png",
    mimeType: "image/png",
    buffer: png,
  });

  const save = form.getByRole("button", { name: /Approve & save/ });
  await expect(save).toBeEnabled({ timeout: 90_000 });
  await expect(form.getByLabel("Type")).toHaveValue("doctor_visit");
  await expect(form.getByLabel("Date")).toHaveValue("2026-12-03");
  await expect(form.getByLabel("Doctor / Provider")).toHaveValue(/Meena/);
  await expect(form.getByLabel("Diagnosis")).toHaveValue(/Viral fever/i);
  await expect(form.getByLabel("Reason")).toHaveValue("Typed reason");
  const meds = form.getByRole("region", { name: "Medicines" });
  await expect(meds).toContainText(/2/);

  // Nothing is saved before approval.
  const before = await api<unknown[]>(
    session,
    `${API}/members/${memberId}/records`,
  );
  expect(before.body).toHaveLength(0);

  await save.click();
  await expect(page).toHaveURL(new RegExp(`/members/${memberId}/records/`), {
    timeout: 15_000,
  });
  const records = await api<{ summary: string | null; diagnosis: string }[]>(
    session,
    `${API}/members/${memberId}/records`,
  );
  expect(records.body).toHaveLength(1);
  expect(records.body[0].summary).toContain("Typed reason");
  expect(records.body[0].diagnosis).toMatch(/Viral fever/i);
  const medicines = await api<{ medicine: string }[]>(
    session,
    `${API}/members/${memberId}/medications`,
  );
  expect(medicines.body.map((m) => m.medicine).sort()).toEqual([
    "Dolo",
    "Pantop",
  ]);
});

test("drop a prescription PDF: medicines reviewed and added", async ({
  page,
  browser,
}) => {
  const session = await freshSession(page, `e2e-scan-rx-${Date.now()}`);
  const memberId = await createMember(session, "Rx Patient");
  const pdf = await renderPdf(browser, PRESCRIPTION_HTML);

  await page.goto(`/members/${memberId}`);
  await expect(page.getByRole("button", { name: "Scan record" })).toBeVisible();
  await dropFile(page, {
    name: "prescription.pdf",
    mimeType: "application/pdf",
    buffer: pdf,
  });

  const dialog = page.getByRole("dialog", { name: "Scan medical record" });
  const meds = dialog.getByRole("region", { name: "Medicines" });
  await expect(meds).toBeVisible({ timeout: 60_000 });
  await expect(dialog.getByLabel("Diagnosis")).toHaveValue("Viral fever");
  await expect(meds.getByLabel("Medicine name").first()).toHaveValue("Dolo");
  await expect(meds.getByLabel("Dolo strength")).toHaveValue("650 mg");

  // Untick Pantop: only Dolo should be added.
  await meds
    .getByRole("checkbox", { name: "Add Pantop to the schedule" })
    .uncheck();
  await dialog.getByRole("button", { name: /Approve & save/ }).click();
  await expect(page).toHaveURL(new RegExp(`/members/${memberId}/records/`), {
    timeout: 15_000,
  });

  const saved = await api<
    { medicine: string; schedule_json: { slots?: string[] } | null }[]
  >(session, `${API}/members/${memberId}/medications`);
  expect(saved.body.map((m) => m.medicine)).toEqual(["Dolo"]);
  expect(saved.body[0].schedule_json?.slots).toEqual(["morning", "dinner"]);

  const records = await api<
    { diagnosis: string | null; attachments: unknown[] }[]
  >(session, `${API}/members/${memberId}/records`);
  expect(records.body[0].diagnosis).toBe("Viral fever");
});

/** A fake Ollama (OpenAI-compatible API) that "reads" the prescription. */
async function startFakeOllama(): Promise<{
  url: string;
  prompts: string[];
  server: Server;
}> {
  const prompts: string[] = [];
  const answer = {
    kind: "prescription",
    record_date: "2026-12-03",
    doctor_name: "Meena Iyer",
    facility: "Sunrise Clinic",
    reason: "Fever, body ache",
    diagnosis: "Viral fever (read by AI)",
    investigations: null,
    advice: "Plenty of fluids",
    labs: [],
    medicines: [
      {
        medicine: "Dolo 650",
        dose_form: "Tab",
        dosage: "1 tab",
        slots: ["morning", "dinner"],
        timing: "After food",
        duration_days: 5,
        prn: false,
      },
    ],
  };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/v1/models") {
        res.end(JSON.stringify({ data: [{ id: "fake-llm" }] }));
      } else if (req.url === "/v1/chat/completions") {
        prompts.push(JSON.parse(body).messages[1].content);
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: { role: "assistant", content: JSON.stringify(answer) },
              },
            ],
          }),
        );
      } else {
        res.statusCode = 404;
        res.end("{}");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/v1`, prompts, server };
}

test("AI reading (fake local Ollama) fills the form; saved on approval", async ({
  page,
  browser,
}) => {
  const ollama = await startFakeOllama();
  try {
    const session = await freshSession(page, `e2e-scan-ai-${Date.now()}`);
    const memberId = await createMember(session, "AI Patient");

    // Turn AI reading on in Settings → Household.
    await page.goto("/settings");
    await page.getByRole("tab", { name: /household/i }).click();
    const section = page.getByRole("region", { name: "AI reading" });
    await section.getByLabel("Server URL").fill(ollama.url);
    await section.getByRole("button", { name: /load models/i }).click();
    await expect(section.getByText(/1 model available/)).toBeVisible();
    await expect(section.getByRole("combobox", { name: "Model" })).toHaveValue(
      "fake-llm",
    );
    await section.getByLabel(/use ai/i).check();
    await section.getByRole("button", { name: "Save" }).click();
    await expect
      .poll(
        async () =>
          (await api<{ enabled: boolean }>(session, `${API}/scan-ai/settings`))
            .body.enabled,
      )
      .toBe(true);

    await page.goto(`/members/${memberId}`);
    await expect(
      page.getByRole("button", { name: "Scan record" }),
    ).toBeVisible();
    await dropFile(page, {
      name: "prescription.pdf",
      mimeType: "application/pdf",
      buffer: await renderPdf(browser, PRESCRIPTION_HTML),
    });

    const dialog = page.getByRole("dialog", { name: "Scan medical record" });
    await expect(dialog.getByText(/Filled in by AI \(fake-llm\)/)).toBeVisible({
      timeout: 60_000,
    });
    // The PDF's own text went to the model, not the file.
    expect(ollama.prompts).toHaveLength(1);
    expect(ollama.prompts[0]).toContain("Dolo 650");
    await expect(dialog.getByLabel("Diagnosis")).toHaveValue(
      "Viral fever (read by AI)",
    );
    const meds = dialog.getByRole("region", { name: "Medicines" });
    await expect(meds.getByLabel("Medicine name")).toHaveCount(1);

    // Nothing is saved before approval.
    const before = await api<unknown[]>(
      session,
      `${API}/members/${memberId}/records`,
    );
    expect(before.body).toEqual([]);

    await dialog.getByRole("button", { name: /Approve & save/ }).click();
    await expect(page).toHaveURL(new RegExp(`/members/${memberId}/records/`), {
      timeout: 15_000,
    });
    const records = await api<
      {
        diagnosis: string | null;
        clinical_data: Record<string, unknown> | null;
      }[]
    >(session, `${API}/members/${memberId}/records`);
    expect(records.body[0].diagnosis).toBe("Viral fever (read by AI)");
    expect(records.body[0].clinical_data?.read_by).toBe("ollama:fake-llm");
    const saved = await api<{ medicine: string }[]>(
      session,
      `${API}/members/${memberId}/medications`,
    );
    expect(saved.body.map((m) => m.medicine)).toEqual(["Dolo 650"]);
  } finally {
    ollama.server.close();
  }
});
