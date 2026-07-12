import { expect, test } from "@playwright/test";

// The second stack (playwright.config.js) is pointed at tests/fixtures/runnable-ts,
// whose computeTotal() can actually be executed.
const APP = "http://127.0.0.1:5182";

async function openProjectWithFlow(page) {
  await page.goto(`${APP}/`);
  await page.getByRole("button", { name: "Create project" }).click();
  await page.waitForSelector(".tab-bar");

  await page.getByRole("button", { name: "Scan Codebase" }).click();
  await page.getByRole("button", { name: "Analyze repository" }).click();
  await expect(page.locator(".scan-catalog")).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: "Generate best matching flow" }).click();
  await expect(page.locator(".fn-node").first()).toBeVisible({ timeout: 30000 });
}

function functionNode(page, name) {
  return page.locator(".fn-node", { has: page.locator(`input[value="${name}"]`) }).first();
}

test("run with tracing: real values land on the canvas and are saved as a trace", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept()); // the "this runs your real code" consent
  await openProjectWithFlow(page);

  // Select computeTotal and give it real arguments.
  await functionNode(page, "computeTotal").locator(".fn-state-pill").click();
  await expect(page.locator(".run-args")).toBeVisible();
  await page
    .locator(".run-args")
    .fill('[{"items":[{"price":100,"qty":2},{"price":50,"qty":1}],"coupon":"SAVE5","apiKey":"supersecret"}]');
  await page.getByRole("button", { name: "▶ Run with tracing" }).click();

  // The run summary reports what was captured.
  const summary = page.locator(".loaded-scan").last();
  await expect(summary).toContainText("completed", { timeout: 30000 });
  await expect(summary).toContainText("call(s) captured");
  await expect(summary).toContainText("263.75"); // the real computed total

  // The captured values are written onto the node as a new state.
  await expect(functionNode(page, "computeTotal").locator(".fn-state-pill")).toContainText("run ");

  // The right panel shows the real argument value for the traced node.
  await functionNode(page, "computeTotal").locator(".fn-state-pill").click();
  await page.locator(".fn-node-body .port-list button").first().click();
  await expect(page.locator(".right-panel textarea").last()).toContainText("SAVE5");

  // And the run persisted as a replayable trace.
  await expect(page.locator(".trace-list .trace-open").first()).toContainText("run ");

  // The captured order is playable.
  await page.getByRole("button", { name: "Play captured run" }).click();
  await expect(page.locator(".anim-status")).toBeVisible();
});

test("secrets are redacted before they reach the canvas", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  await openProjectWithFlow(page);

  await functionNode(page, "computeTotal").locator(".fn-state-pill").click();
  await page.locator(".run-args").fill('[{"items":[{"price":10,"qty":1}],"apiKey":"supersecret"}]');
  await page.getByRole("button", { name: "▶ Run with tracing" }).click();
  await expect(page.locator(".loaded-scan").last()).toContainText("completed", { timeout: 30000 });

  await functionNode(page, "computeTotal").locator(".fn-state-pill").click();
  await page.locator(".fn-node-body .port-list button").first().click();
  const note = page.locator(".right-panel textarea").last();
  await expect(note).toContainText("•••");
  await expect(note).not.toContainText("supersecret");
});

test("a saved trace can be replayed onto the canvas later", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  await openProjectWithFlow(page);

  await functionNode(page, "computeTotal").locator(".fn-state-pill").click();
  await page.locator(".run-args").fill('[{"items":[{"price":100,"qty":1}]}]');
  await page.getByRole("button", { name: "▶ Run with tracing" }).click();
  await expect(page.locator(".loaded-scan").last()).toContainText("completed", { timeout: 30000 });

  // Reload: the canvas document persists, and so does the trace.
  await page.reload();
  await expect(page.locator(".trace-list .trace-open").first()).toBeVisible({ timeout: 20000 });

  await page.locator(".trace-list .trace-open").first().click();
  await expect(page.locator(".loaded-scan").last()).toContainText("call(s) captured", { timeout: 20000 });
  await expect(functionNode(page, "computeTotal").locator(".fn-state-pill")).toContainText("run ");
});
