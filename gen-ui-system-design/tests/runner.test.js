import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mapTraceEvents } from "../scanner/index.js";

const directory = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(directory, "fixtures", name);
const harness = (language) => path.join(directory, "..", "runner", language);

// Spawn a harness the way the server does: trace events arrive on fd 3.
function runHarness(command, commandArgs, cwd) {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, {
      cwd,
      env: { ...process.env, FF_TRACE_FD: "3" },
      stdio: ["ignore", "pipe", "pipe", "pipe"],
    });
    let stderr = "";
    let buffer = "";
    const events = [];
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.stdio[3].on("data", (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) events.push(JSON.parse(line));
      }
    });
    child.on("close", (code) => resolve({ code, events, stderr }));
  });
}

const CART = { items: [{ price: 100, qty: 2 }, { price: 50, qty: 1 }], coupon: "SAVE5", apiKey: "supersecret" };

test("node harness traces a TypeScript function with real values and redaction", async () => {
  const root = fixture("runnable-ts");
  const { code, events, stderr } = await runHarness(
    process.execPath,
    [
      path.join(harness("node"), "harness.mjs"),
      "--root", root, "--file", "src/calc.ts", "--fn", "computeTotal",
      "--args", JSON.stringify([CART]),
    ],
    root
  );

  assert.equal(code, 0, stderr);

  const calls = events.filter((event) => event.kind === "call");
  const names = calls.map((event) => event.fn);
  assert.ok(names.includes("computeTotal"));
  assert.ok(names.includes("subtotal"), "the TS import ('./money.js' -> money.ts) should resolve");
  assert.ok(names.includes("taxFor"));

  const entry = calls.find((event) => event.fn === "computeTotal");
  assert.equal(entry.file, "src/calc.ts");
  assert.equal(entry.args.cart.apiKey, "•••", "secret-looking keys must be redacted");
  assert.equal(entry.args.cart.coupon, "SAVE5");

  const entryReturn = events.find((event) => event.kind === "return" && event.of === entry.seq);
  assert.equal(entryReturn.result.total, 263.75);

  const inner = calls.find((event) => event.fn === "subtotal");
  assert.equal(inner.parentSeq, entry.seq, "nesting must be preserved");

  const done = events.find((event) => event.kind === "done");
  assert.equal(done.result.total, 263.75);
});

const hasPython = spawnSync(process.env.FF_PYTHON || "python3", ["--version"]).status === 0;

test("python harness emits the same protocol", { skip: !hasPython }, async () => {
  const root = fixture("runnable-py");
  const { code, events, stderr } = await runHarness(
    process.env.FF_PYTHON || "python3",
    [
      path.join(harness("python"), "harness.py"),
      "--root", root, "--file", "calc.py", "--fn", "compute_total",
      "--args", JSON.stringify([{ items: CART.items, api_key: "topsecret" }]),
    ],
    root
  );

  assert.equal(code, 0, stderr);

  const calls = events.filter((event) => event.kind === "call");
  const names = calls.map((event) => event.fn);
  assert.ok(names.includes("compute_total"));
  assert.ok(names.includes("subtotal"));
  assert.ok(names.includes("tax_for"));

  const entry = calls.find((event) => event.fn === "compute_total");
  assert.equal(entry.args.cart.api_key, "•••");

  const done = events.find((event) => event.kind === "done");
  assert.equal(done.result.total, 268.75);
});

test("trace events map onto indexed symbol ids", async () => {
  const root = fixture("runnable-ts");
  const { events } = await runHarness(
    process.execPath,
    [
      path.join(harness("node"), "harness.mjs"),
      "--root", root, "--file", "src/calc.ts", "--fn", "computeTotal",
      "--args", JSON.stringify([CART]),
    ],
    root
  );

  const mapped = mapTraceEvents({ inputPath: root, events }).events;
  const entry = mapped.find((event) => event.kind === "call" && event.fn === "computeTotal");
  assert.ok(entry.symbolId, "the entry call should map to an indexed symbol");
  const entryReturn = mapped.find((event) => event.kind === "return" && event.of === entry.seq);
  assert.equal(entryReturn.symbolId, entry.symbolId, "returns inherit the call's symbol");

  const helper = mapped.find((event) => event.kind === "call" && event.fn === "subtotal");
  assert.ok(helper.symbolId);
  assert.notEqual(helper.symbolId, entry.symbolId);
});
