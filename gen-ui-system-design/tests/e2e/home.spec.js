import { expect, test } from "@playwright/test";

// Stack 1 is launched against tests/fixtures/typescript-payment, so the home
// page should always offer that repo.
const APP = "http://127.0.0.1:5181";

test("the launched repo is always offered — before and after a project exists", async ({ page }) => {
  await page.goto(`${APP}/`);

  const card = page.locator(".quick-start");
  await expect(card).toBeVisible({ timeout: 20000 });
  await expect(card).toContainText("typescript-payment");
  await expect(card.getByRole("button", { name: "Create project" })).toBeVisible();

  // The project list must actually finish loading (a dead Supabase URL used to
  // leave the page stuck on "Loading…").
  await expect(page.getByText("Loading…")).toHaveCount(0, { timeout: 20000 });

  await card.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/project\//, { timeout: 20000 });

  // Back home: the card is STILL there — now offering to open what exists, and
  // still able to start another project on the same repo.
  await page.goto(`${APP}/`);
  await expect(card).toBeVisible({ timeout: 20000 });
  await expect(card.getByRole("button", { name: "Open project" })).toBeVisible();
  await expect(card.getByRole("button", { name: "New project" })).toBeVisible();
  await expect(page.locator(".project-card")).toHaveCount(1);

  // Open project goes to the one we made.
  await card.getByRole("button", { name: "Open project" }).click();
  await expect(page).toHaveURL(/\/project\//, { timeout: 20000 });
});
