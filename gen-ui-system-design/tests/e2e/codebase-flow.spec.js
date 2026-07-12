import { expect, test } from "@playwright/test";

// The launcher points at tests/fixtures/typescript-payment (CODEBASE_DEFAULT_PATH),
// so the home page offers a one-click project for it.
async function openLauncherProject(page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("navigation")).toBeVisible();
}

async function canvasFunctionNames(page) {
  return page
    .locator(".fn-node-top input")
    .evaluateAll((inputs) => inputs.map((input) => input.value));
}

test("a user can open a project, scan the repo, and inspect grounded evidence", async ({ page }) => {
  await openLauncherProject(page);

  // The project opens with a canvas tab and a chat tab.
  await expect(page.locator(".tab-canvas .tab-label").first()).toContainText("Flows");
  await expect(page.locator(".tab-chat .tab-label").first()).toContainText("Chat");

  await page.getByRole("button", { name: "Scan Codebase" }).click();
  const pathInput = page.getByPlaceholder("/Users/apple/Desktop/my-app");
  await expect(pathInput).toHaveValue(/typescript-payment$/);
  await page.getByRole("button", { name: "Analyze repository" }).click();

  await expect(page.getByText("Discovered flows", { exact: true })).toBeVisible();
  const paymentFlow = page.getByText("POST /payments", { exact: true }).first();
  await expect(paymentFlow).toBeVisible();
  await paymentFlow.locator("xpath=ancestor::label").getByRole("checkbox").check();

  await page.getByRole("button", { name: "Load 1 selected flow" }).click();
  await expect.poll(() => canvasFunctionNames(page), { timeout: 10000 }).toContain("checkout");
  await expect.poll(() => canvasFunctionNames(page)).toContain("initializePayment");

  await page.evaluate(() => {
    const wire = window.flowTools.listWires()[0];
    window.flowTools.selectWire(wire.id);
  });
  await expect(page.getByText("Data flowing across this connection")).toBeVisible();
  const details = page.locator(".edge-flow-details code");
  await expect(details.nth(0)).toContainText("request.body.orderId");
  await expect(details.nth(2)).toContainText("src/server.ts:");
});

test("the chat tab answers with text and a diagram that can become a canvas tab", async ({ page }) => {
  await openLauncherProject(page);

  await page.locator(".tab-chat .tab-label").first().click();
  await expect(page.getByPlaceholder(/Ask about this codebase/)).toBeVisible();

  await page.getByRole("button", { name: "What does this repo do?" }).click();

  const assistant = page.locator(".chat-message.assistant .chat-bubble").last();
  await expect(assistant).toBeVisible({ timeout: 20000 });
  await expect(assistant).toContainText(/function/i);

  // The reply carries a mini diagram; promote it to a full canvas tab.
  const diagram = page.locator(".chat-diagram").first();
  await expect(diagram).toBeVisible();
  await diagram.getByRole("button", { name: "Open as canvas tab" }).click();

  await expect(page.getByRole("button", { name: "Scan Codebase" })).toBeVisible();
  await expect.poll(() => canvasFunctionNames(page), { timeout: 10000 }).toContain("checkout");
});
