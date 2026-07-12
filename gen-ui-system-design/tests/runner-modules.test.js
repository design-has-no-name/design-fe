import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const directory = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(directory, "fixtures", name);
const harnessPath = path.join(directory, "..", "runner", "node", "harness.mjs");

function runHarness({ root, file, fn, args }) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [harnessPath, "--root", root, "--file", file, "--fn", fn, "--args", JSON.stringify(args)],
      { cwd: root, env: { ...process.env, FF_TRACE_FD: "3" }, stdio: ["ignore", "pipe", "pipe", "pipe"] }
    );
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

test("CommonJS projects are traced through require()", async () => {
  const { code, events, stderr } = await runHarness({
    root: fixture("runnable-cjs"),
    file: "index.js",
    fn: "checkout",
    args: [{ amount: 60, coupon: "SAVE10" }],
  });

  assert.equal(code, 0, stderr);
  const names = events.filter((event) => event.kind === "call").map((event) => event.fn);
  assert.ok(names.includes("checkout"));
  assert.ok(names.includes("applyDiscount"));
  assert.ok(names.includes("formatTotal"), "a required CJS module should be instrumented too");

  const done = events.find((event) => event.kind === "done");
  assert.equal(done.result.total, 50);
  assert.equal(done.result.display, "$50.00");
});

test("a function the module never exports can still be invoked", async () => {
  const { code, events, stderr } = await runHarness({
    root: fixture("runnable-cjs"),
    file: "index.js",
    fn: "applyDiscount", // not in module.exports
    args: [80, "SAVE10"],
  });

  assert.equal(code, 0, stderr);
  const done = events.find((event) => event.kind === "done");
  assert.equal(done.result, 70);
});

test("imports through tsconfig path aliases resolve", async () => {
  const { code, events, stderr } = await runHarness({
    root: fixture("runnable-ts"),
    file: "src/aliased.ts",
    fn: "quote",
    args: [200],
  });

  assert.equal(code, 0, stderr);
  const names = events.filter((event) => event.kind === "call").map((event) => event.fn);
  assert.ok(names.includes("quote"));
  assert.ok(names.includes("taxFor"), '"@money/money" should resolve to src/money.ts');

  const done = events.find((event) => event.kind === "done");
  assert.equal(done.result.tax, 15);
});
