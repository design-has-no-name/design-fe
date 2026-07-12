import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { getSymbols } from "../scanner/index.js";
import { startAttachSession, stopAttachSession } from "../runner/attach.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(directory, "fixtures", "live-app");

const INSPECT_PORT = 9331;
const APP_PORT = 8978;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs = 8000, interval = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(interval);
  }
  throw new Error("Timed out waiting for condition.");
}

test("live attach captures real traffic from an --inspect process", async () => {
  const child = spawn(
    process.execPath,
    [`--inspect=127.0.0.1:${INSPECT_PORT}`, "app.mjs"],
    { cwd: root, env: { ...process.env, PORT: String(APP_PORT) }, stdio: ["ignore", "pipe", "pipe"] }
  );

  let session = null;
  try {
    // Wait until both the app and its inspector answer.
    await waitFor(() =>
      fetch(`http://127.0.0.1:${APP_PORT}/?name=ping`).then(() => true).catch(() => false)
    );

    const { symbols } = getSymbols({ inputPath: root });
    assert.ok(symbols.some((symbol) => symbol.name === "greet"));

    session = await startAttachSession({
      root,
      inspectUrl: `http://127.0.0.1:${INSPECT_PORT}`,
      symbols,
    });
    assert.equal(session.status, "recording");
    assert.ok(session.probed >= 2, "greet and decorate should both be probed");

    const hits = [];
    session.emitter.on("event", (event) => hits.push(event));

    // Real traffic against the live process.
    const body = await (await fetch(`http://127.0.0.1:${APP_PORT}/?name=ada`)).text();
    assert.equal(body, "✦ hello ada ✦");

    await waitFor(() => hits.some((event) => event.fn === "decorate"));

    const greetHit = hits.find((event) => event.fn === "greet");
    assert.ok(greetHit, "the greet call should be captured");
    assert.equal(greetHit.args.name, "ada", "real argument values should be captured");
    assert.equal(greetHit.args.apiKey, "•••", "secret-looking parameters must be redacted");
    assert.ok(greetHit.symbolId, "hits carry the indexed symbol id");

    const decorateHit = hits.find((event) => event.fn === "decorate");
    assert.equal(decorateHit.args.text, "hello ada");
    assert.equal(
      decorateHit.parentSymbolId,
      greetHit.symbolId,
      "nesting should be recovered from the call stack"
    );

    // The process keeps running normally after captures.
    const second = await (await fetch(`http://127.0.0.1:${APP_PORT}/?name=lin`)).text();
    assert.equal(second, "✦ hello lin ✦");
  } finally {
    if (session) await stopAttachSession(session.id);
    child.kill("SIGKILL");
  }
});
