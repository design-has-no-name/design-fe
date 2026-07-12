import { expect, test } from "@playwright/test";

const APP = "http://127.0.0.1:5182";

// The design agent's model call is stubbed at the network boundary: the server
// needs a real GEMINI_API_KEY, and we want the UI contract tested, not Gemini.
// The response shape below is exactly what /api/design returns.
async function stubDesign(page, document) {
  await page.route("**/api/design", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        summary: "Designed a checkout flow with Stripe and an orders table.",
        document,
        applied: ["added fn-checkout", "added ext-stripe", "added db-orders"],
        rejected: [],
        operations: 5,
      }),
    });
  });
}

const DESIGNED = {
  nodes: [
    {
      id: "fn-checkout",
      type: "functionNode",
      position: { x: 80, y: 120 },
      data: {
        variableName: "order",
        functionName: "checkoutDesigned",
        states: [
          { id: "st-1", name: "Design", parentStateKey: null, args: [], returns: [], extraNote: "" },
        ],
      },
    },
    {
      id: "ext-stripe",
      type: "externalNode",
      position: { x: 440, y: 120 },
      data: { label: "POST /charges", service: "Stripe", description: "" },
    },
  ],
  edges: [
    { id: "e1", source: "fn-checkout", target: "ext-stripe", type: "step", animated: true, label: "charge card" },
  ],
  selectedStateByNodeId: { "fn-checkout": "st-1" },
  expandedNodeIds: [],
};

test("the design agent creates a diagram on an empty canvas, and it can be undone", async ({ page }) => {
  await page.goto(`${APP}/`);
  await page.getByRole("button", { name: "Create project" }).click();
  await page.waitForSelector(".tab-bar");

  await stubDesign(page, DESIGNED);

  // The design bar opens from the canvas.
  await page.getByRole("button", { name: "✎ Design with AI" }).click();
  await expect(page.locator(".design-bar")).toBeVisible();

  await page
    .locator(".design-input-row textarea")
    .fill("Design a checkout flow with Stripe");
  await page.getByRole("button", { name: "Apply", exact: true }).click();

  // The diagram is on the canvas, editable like any other.
  await expect(page.locator(".design-result")).toContainText("Designed a checkout flow");
  await expect(page.locator('.fn-node input[value="checkoutDesigned"]')).toBeVisible();
  await expect(page.locator(".flow-node.node-external")).toContainText("POST /charges");

  // Undo restores the canvas as it was before the agent touched it.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator('.fn-node input[value="checkoutDesigned"]')).toHaveCount(0);
});

test("a designed diagram survives a reload", async ({ page }) => {
  await page.goto(`${APP}/`);
  await page.getByRole("button", { name: "Create project" }).click();
  await page.waitForSelector(".tab-bar");
  await stubDesign(page, DESIGNED);

  await page.getByRole("button", { name: "✎ Design with AI" }).click();
  await page.locator(".design-input-row textarea").fill("Design a checkout flow");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.locator('.fn-node input[value="checkoutDesigned"]')).toBeVisible();

  await page.reload();
  await expect(page.locator('.fn-node input[value="checkoutDesigned"]')).toBeVisible({ timeout: 20000 });
});

test("the design bar and its prompt input are fully on screen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${APP}/`);
  await page.getByRole("button", { name: "Create project" }).click();
  await page.waitForSelector(".tab-bar");

  const viewport = page.viewportSize();
  const fits = (box) => box && box.y >= 0 && box.y + box.height <= viewport.height;

  // The launcher button must not hang below the fold (it did: the side panels
  // were 100vh inside a shell that already had a tab bar above them).
  const fab = page.locator(".design-fab");
  await expect(fab).toBeVisible();
  expect(fits(await fab.boundingBox()), "the Design with AI button is cut off").toBe(true);

  await fab.click();
  const bar = page.locator(".design-bar");
  await expect(bar).toBeVisible();
  expect(fits(await bar.boundingBox()), "the design bar is cut off").toBe(true);

  const input = page.locator(".design-input-row textarea");
  await expect(input).toBeVisible();
  expect(fits(await input.boundingBox()), "the prompt input is cut off").toBe(true);

  // And it is actually typeable where it sits.
  await input.fill("add a cache");
  await expect(input).toHaveValue("add a cache");
});
