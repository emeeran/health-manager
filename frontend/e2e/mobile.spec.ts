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

    await tabBar.getByRole("button", { name: "More" }).click();
    await tabBar.getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings/);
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
      page.getByRole("group", { name: "Quick actions" }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.goto("/medicines");
    await expect(page.getByRole("combobox", { name: "Member" })).toBeVisible();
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
    await expect(page.getByRole("combobox", { name: "Member" })).toHaveValue(
      memberId,
    );
  });
});
