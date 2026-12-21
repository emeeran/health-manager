import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { createMember, freshSession } from "./helpers";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(HERE, "fixtures", "test-medical.png");

test.describe("New record form", () => {
  test("creates a doctor visit with diagnosis", async ({ page }) => {
    const session = await freshSession(page, `e2e-rec-${Date.now()}`);
    const memberId = await createMember(session, "Record Patient");
    await page.goto(`/members/${memberId}`);

    await page.getByRole("button", { name: "New record" }).click();
    const dialog = page.getByRole("dialog", { name: "New record" });
    const form = dialog.getByRole("form", { name: "New record form" });

    // Submit stays disabled until a type is chosen.
    await expect(
      form.getByRole("button", { name: "Create record" }),
    ).toBeDisabled();
    await form.getByLabel("Type").selectOption("doctor_visit");
    await form.getByLabel("Doctor / Provider").fill("Dr Form");
    await form.getByLabel("Diagnosis").fill("Form-itis");
    await form.getByRole("button", { name: "Create record" }).click();

    // Landing on the record detail proves the record was created.
    await expect(page).toHaveURL(new RegExp(`/members/${memberId}/records/`));
    await expect(
      page.getByRole("heading", { name: "Visit to Doctor" }),
    ).toBeVisible();
    await expect(page.getByText("Form-itis")).toBeVisible();
    await expect(page.getByText("Dr Form")).toBeVisible();
  });

  test("attaches documents while creating a lab report", async ({ page }) => {
    test.setTimeout(120_000); // real on-device OCR of the attached photo
    test.skip(!existsSync(FIXTURE_PATH), "fixture image missing");
    const session = await freshSession(page, `e2e-rec-att-${Date.now()}`);
    const memberId = await createMember(session, "Lab Patient");
    await page.goto(`/members/${memberId}`);

    await page.getByRole("button", { name: "New record" }).click();
    const form = page
      .getByRole("dialog", { name: "New record" })
      .getByRole("form", { name: "New record form" });
    await form.getByLabel("Type").selectOption("lab_test");
    await form.locator("#wizard-attachments").setInputFiles(FIXTURE_PATH);
    await expect(
      form
        .getByRole("list", { name: "Documents" })
        .getByText("test-medical.png"),
    ).toBeVisible();
    // The document is read to fill the form; the type the user chose stays.
    const save = form.getByRole("button", { name: "Approve & save" });
    await expect(save).toBeEnabled({ timeout: 90_000 });
    await expect(form.getByLabel("Type")).toHaveValue("lab_test");
    await save.click();

    await expect(page).toHaveURL(new RegExp(`/members/${memberId}/records/`));
    await expect(page.getByRole("heading", { name: "Lab Test" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /test-medical\.png/ }),
    ).toBeVisible();
  });
});
