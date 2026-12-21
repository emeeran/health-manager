import { expect, test, type Page } from "@playwright/test";
import { API, api, createMember, freshSession } from "./helpers";

// Phone-sized viewport (Android APK / mobile browser layout).
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

/** The scrolling <main> must never be wider than the screen. */
async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main");
    return main ? main.scrollWidth - main.clientWidth : 0;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe("Mobile layout", () => {
  test("tab bar replaces the sidebar and navigates", async ({ page }) => {
    await freshSession(page, `e2e-mobile-nav-${Date.now()}`);
    await page.goto("/");

    await expect(
      page.getByRole("navigation", { name: "Main navigation" }),
    ).toBeHidden();
    const tabBar = page.getByRole("navigation", { name: "Tab bar" });
    await expect(tabBar).toBeVisible();

    await tabBar.getByRole("link", { name: "Medicines" }).click();
    await expect(page).toHaveURL(/\/medicines/);

    // Less frequent screens, theme and account live in the More sheet.
    await tabBar.getByRole("button", { name: "More" }).click();
    const more = page.getByRole("dialog", { name: "More" });
    await more.getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings/);
    await expect(more).toBeHidden();
  });

  test("quick add asks whose record, then opens the scan", async ({ page }) => {
    const session = await freshSession(page, `e2e-mobile-add-${Date.now()}`);
    const a = await createMember(session, "Quick Add A");
    await createMember(session, "Quick Add B");
    await page.goto("/");

    await page.getByRole("button", { name: "Quick add" }).click();
    await page.getByRole("button", { name: /Scan a record/ }).click();
    await page.getByRole("button", { name: /Quick Add A/ }).click();
    await expect(page).toHaveURL(new RegExp(`/members/${a}`));
    await expect(page.getByRole("dialog")).toBeVisible();
  });

  test("list screens add through a sheet from the top bar", async ({
    page,
  }) => {
    await freshSession(page, `e2e-mobile-sheet-${Date.now()}`);
    await page.goto("/members");
    await expect(page.getByRole("form", { name: "Add member" })).toBeHidden();

    await page.getByRole("button", { name: "Add member" }).click();
    const sheet = page.getByRole("dialog", { name: "Add a member" });
    await sheet.getByLabel("Full name").fill("Sheet Person");
    await sheet.getByRole("button", { name: "Add member" }).click();
    await expect(sheet).toBeHidden();
    await expect(
      page.getByRole("link", { name: /Sheet Person/ }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("home leads with health overview and does not overflow", async ({
    page,
  }) => {
    const session = await freshSession(page, `e2e-mobile-home-${Date.now()}`);
    await createMember(session, "Phone Patient With A Rather Long Name");
    await page.goto("/");

    const overview = page.getByRole("region", { name: "Health overview" });
    await expect(overview).toBeVisible();
    await expect(
      overview.getByRole("link", { name: /Phone Patient/ }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.goto("/medicines");
    await expect(
      page.getByRole("region", { name: "Manage medicines" }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("member page shows today's medicines with a manage link", async ({
    page,
  }) => {
    const session = await freshSession(page, `e2e-mobile-meds-${Date.now()}`);
    const memberId = await createMember(session, "Dose Patient");
    const res = await api(session, `${API}/members/${memberId}/medications`, {
      method: "POST",
      body: { medicine: "Metformin", dosage: "500 mg" },
    });
    expect(res.status).toBe(201);

    await page.goto(`/members/${memberId}`);
    const card = page.getByRole("region", { name: /Today's medicines/ });
    await expect(card).toContainText("Metformin 500 mg");
    await expectNoHorizontalOverflow(page);

    await card.getByRole("link", { name: "Manage" }).click();
    await expect(page).toHaveURL(new RegExp(`/medicines\\?member=${memberId}`));
    // Phones list medicines as cards, not the wide table.
    await expect(
      page.getByRole("list", { name: "Medicine schedule" }),
    ).toContainText("Metformin");
  });
});
