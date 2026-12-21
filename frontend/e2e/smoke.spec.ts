import { expect, test } from "@playwright/test";
import { createMember, freshSession } from "./helpers";

test("home dashboard renders after login", async ({ page }) => {
  const username = `e2e-smoke-${Date.now()}`;
  const session = await freshSession(page, username);
  await createMember(session, "Smoke Patient");

  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: /Good (morning|afternoon|evening)/ }),
  ).toBeVisible();
  await expect(page.getByText(/1 member/)).toBeVisible();

  // The health overview lists the member and links to their page.
  const overview = page.getByRole("region", { name: "Health overview" });
  await expect(
    overview.getByRole("link", { name: /Smoke Patient/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Quick actions" }),
  ).toBeVisible();
});
