import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

// This spec drives live attach against a REAL process: it starts the live-app
// fixture under --inspect, attaches from the UI, sends traffic, and checks the
// canvas lights up with the captured values.
//
// The UI stack is the runnable-ts one (port 5182); we point its scan at the
// live-app fixture explicitly, so the canvas holds the functions being probed.

const directory = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(directory, "..", "..");
const liveAppDir = path.join(repoRoot, "tests", "fixtures", "live-app");
const APP = "http://127.0.0.1:5182";
const INSPECT_PORT = 9245;
const LIVE_PORT = 8992;

let child;

test.beforeAll(async () => {
  child = spawn(
    process.execPath,
    [`--inspect=127.0.0.1:${INSPECT_PORT}`, "app.mjs"],
    { cwd: liveAppDir, env: { ...process.env, PORT: String(LIVE_PORT) }, stdio: ["ignore", "pipe", "pipe"] }
  );
  // Wait for the app to answer.
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      await fetch(`http://127.0.0.1:${LIVE_PORT}/?name=warmup`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  throw new Error("The live fixture app did not start.");
});

test.afterAll(() => {
  child?.kill("SIGKILL");
});

test("live attach records real traffic and writes the captured values onto the canvas", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());

  await page.goto(`${APP}/`);
  await page.getByRole("button", { name: "Create project" }).click();
  await page.waitForSelector(".tab-bar");

  // Scan the live app's repo so its functions are on the canvas.
  await page.getByRole("button", { name: "Scan Codebase" }).click();
  await page.getByPlaceholder("/Users/apple/Desktop/my-app").fill(liveAppDir);
  await page.getByRole("button", { name: "Analyze repository" }).click();
  await expect(page.locator(".scan-catalog")).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: "Generate best matching flow" }).click();
  await expect(page.locator('.fn-node input[value="greet"]')).toBeVisible({ timeout: 30000 });

  // Attach to the already-running --inspect process.
  await page.getByRole("button", { name: "Attach to running" }).click();
  await page.getByPlaceholder("http://127.0.0.1:9229").fill(`http://127.0.0.1:${INSPECT_PORT}`);
  await page.getByRole("button", { name: "◉ Attach & record" }).click();
  await expect(page.locator(".live-dot.on")).toBeVisible({ timeout: 20000 });

  // Real traffic through the live app.
  for (const name of ["ada", "lin"]) {
    await fetch(`http://127.0.0.1:${LIVE_PORT}/?name=${name}`);
    await page.waitForTimeout(300);
  }

  // The feed shows the real captured arguments, and nodes wear hit badges.
  await expect(page.locator(".live-feed-row").first()).toBeVisible({ timeout: 20000 });
  await expect(page.locator(".live-feed")).toContainText("lin");
  await expect(page.locator(".live-badge").first()).toBeVisible();
  await expect(page.locator(".fn-node.live-hit").first()).toBeVisible();

  // Writing the capture to the canvas creates a state holding the real values.
  await page.getByRole("button", { name: "Write all to canvas" }).click();
  const greetNode = page.locator(".fn-node", { has: page.locator('input[value="greet"]') }).first();
  await expect(greetNode.locator(".fn-state-pill")).toContainText("attach");

  // ...and the capture is saved as a replayable trace.
  await expect(page.locator(".trace-list .trace-open").first()).toContainText("attach");

  await page.getByRole("button", { name: "Stop recording" }).click();

  // The app is unharmed by the probing.
  const response = await fetch(`http://127.0.0.1:${LIVE_PORT}/?name=after`);
  expect(await response.text()).toBe("✦ hello after ✦");
});
