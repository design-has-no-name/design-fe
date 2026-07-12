import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startLaunchSession, stopLaunchSession } from "../runner/launch.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(directory, "fixtures", "launch-app");
const PORT = 8991;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(100);
  }
  throw new Error("Timed out waiting for condition.");
}

test("launch mode traces a live server with returns, durations and per-request groups", async () => {
  const session = startLaunchSession({
    root,
    entry: "server.mjs",
    env: { PORT: String(PORT) },
  });

  try {
    await waitFor(() => session.status === "running");
    await waitFor(() =>
      fetch(`http://127.0.0.1:${PORT}/?price=50`).then(() => true).catch(() => false)
    );

    // Two real requests through the launched app.
    const first = await (await fetch(`http://127.0.0.1:${PORT}/?price=50`)).json();
    const second = await (await fetch(`http://127.0.0.1:${PORT}/?price=500`)).json();
    assert.equal(first.total, 59.99, "the app must behave exactly as it normally does");
    assert.equal(second.total, 500);

    await waitFor(() => session.events.filter((event) => event.fn === "priceOrder").length >= 2);
    await wait(200);

    const calls = session.events.filter((event) => event.kind === "call");
    const returns = session.events.filter((event) => event.kind === "return");

    // Return values — the thing attach mode cannot give us.
    const priceCalls = calls.filter((event) => event.fn === "priceOrder");
    assert.ok(priceCalls.length >= 2);
    const priceReturn = returns.find((event) => event.of === priceCalls[0].seq);
    assert.ok(priceReturn, "the traced call should have a captured return");
    assert.equal(priceReturn.result.total, 59.99);
    assert.ok(typeof priceReturn.durationMs === "number");

    // Nested helpers are traced too, with their own returns.
    assert.ok(calls.some((event) => event.fn === "subtotal"));
    assert.ok(calls.some((event) => event.fn === "shippingFor"));

    // Redaction still applies to live traffic.
    assert.equal(priceCalls[0].args.order.token, "•••");

    // Per-request grouping survives the await boundary in the handler: the two
    // requests must land in different groups.
    const groups = priceCalls.map((event) => event.group);
    assert.ok(groups.every(Boolean), "every call should carry a group id");
    assert.notEqual(groups[0], groups[1], "separate requests must be separate groups");

    // A request's whole subtree shares its group.
    const groupOfFirst = priceCalls[0].group;
    const inFirstGroup = calls.filter((event) => event.group === groupOfFirst).map((event) => event.fn);
    assert.ok(inFirstGroup.includes("subtotal"), "helpers inherit the request's group");
  } finally {
    stopLaunchSession(session.id);
  }
});
