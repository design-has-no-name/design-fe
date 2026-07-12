#!/usr/bin/env node
// Runs one function from a user project with tracing probes installed.
// Spawned by the server as:
//   node harness.mjs --root /abs/repo --file src/orders.ts --fn placeOrder --args '[{"cartId":"c1"}]'
// Trace events (runner/protocol.md) go to FF_TRACE_FD (default 3); the user
// program's own stdout/stderr are untouched.

import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { instrumentSource } from "./instrument.mjs";

const argv = process.argv.slice(2);
const readArg = (flag) => {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
};

const root = path.resolve(readArg("--root") || process.cwd());
const relativeFile = readArg("--file");
const fnName = readArg("--fn");
const callArgs = JSON.parse(readArg("--args") || "[]");

// ----- trace writer ------------------------------------------------------------

const TRACE_FD = Number(process.env.FF_TRACE_FD || 3);
const MAX_EVENTS = Number(process.env.FF_MAX_EVENTS || 5000);
let eventCount = 0;
let truncated = false;
let writeTarget = TRACE_FD;

function emit(event) {
  if (truncated) return;
  eventCount += 1;
  if (eventCount > MAX_EVENTS) {
    truncated = true;
    event = { kind: "error", message: `Trace truncated after ${MAX_EVENTS} events.` };
  }
  const line = `${JSON.stringify(event)}\n`;
  try {
    fs.writeSync(writeTarget, line);
  } catch {
    writeTarget = 2; // running outside the server: fall back to stderr
    try { fs.writeSync(writeTarget, line); } catch { /* give up quietly */ }
  }
}

// ----- defensive value serialization ---------------------------------------------

const SECRET_KEY = /secret|token|passw|api[_-]?key|authorization|credential|private[_-]?key/i;

function safe(value, depth = 0, seen = new WeakSet()) {
  if (value === null) return null;
  const type = typeof value;
  if (type === "string") return value.length > 400 ? `${value.slice(0, 400)}…(${value.length})` : value;
  if (type === "number" || type === "boolean") return value;
  if (type === "undefined") return "[undefined]";
  if (type === "bigint") return `${value}n`;
  if (type === "function") return `[Function: ${value.name || "anonymous"}]`;
  if (type === "symbol") return String(value);

  if (depth >= 4) return "[deep]";
  if (seen.has(value)) return "[circular]";
  seen.add(value);

  if (value instanceof Error) return { name: value.name, message: safe(value.message, depth + 1, seen) };
  if (value instanceof Date) return value.toISOString();
  if (typeof value.then === "function") return "[Promise]";
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
  if (ArrayBuffer.isView(value)) return `[${value.constructor.name} ${value.length ?? value.byteLength}]`;
  if (value instanceof Map) return `[Map size ${value.size}]`;
  if (value instanceof Set) return `[Set size ${value.size}]`;

  if (Array.isArray(value)) {
    const items = value.slice(0, 20).map((item) => safe(item, depth + 1, seen));
    if (value.length > 20) items.push(`…${value.length - 20} more`);
    return items;
  }

  const out = {};
  let keys = 0;
  for (const key of Object.keys(value)) {
    if (keys >= 24) { out["…"] = "more keys"; break; }
    keys += 1;
    out[key] = SECRET_KEY.test(key) ? "•••" : safe(value[key], depth + 1, seen);
  }
  return out;
}

// ----- probes installed before any user code loads -------------------------------

let seq = 0;
const callStack = [];

globalThis.__ffEnter = (file, line, fn, args) => {
  seq += 1;
  const frame = { seq, start: performance.now() };
  emit({
    kind: "call", seq, parentSeq: callStack.at(-1)?.seq ?? null,
    ts: Date.now(), file, line, fn, args: safe(args),
  });
  callStack.push(frame);
  return frame;
};

globalThis.__ffRet = (frame, value) => {
  if (frame && !frame.returned) {
    frame.returned = true;
    emit({
      kind: "return", of: frame.seq, result: safe(value),
      durationMs: Math.round((performance.now() - frame.start) * 100) / 100,
    });
  }
  return value;
};

globalThis.__ffThrow = (frame, error) => {
  if (frame && !frame.returned) {
    frame.returned = true;
    emit({ kind: "throw", of: frame.seq, error: safe(error) });
  }
};

globalThis.__ffExit = (frame) => {
  if (frame && !frame.returned) {
    // Fell off the end of the function body (implicit undefined return).
    frame.returned = true;
    emit({
      kind: "return", of: frame.seq, result: "[undefined]",
      durationMs: Math.round((performance.now() - frame.start) * 100) / 100,
    });
  }
  const top = callStack.at(-1);
  if (top && top.seq === frame?.seq) callStack.pop();
  else {
    const index = callStack.findIndex((item) => item.seq === frame?.seq);
    if (index >= 0) callStack.splice(index, 1);
  }
};

// ----- module hooks: instrument project files, resolve TS imports ----------------

const SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts"]);
const SKIP_SEGMENTS = /\/(node_modules|dist|build|coverage|\.venv|venv|vendor|\.git)\//;

function projectFileFromUrl(url) {
  if (!url.startsWith("file:")) return null;
  const filePath = fileURLToPath(url);
  if (!filePath.startsWith(root + path.sep)) return null;
  if (SKIP_SEGMENTS.test(filePath)) return null;
  if (!SOURCE_EXTENSIONS.has(path.extname(filePath))) return null;
  return filePath;
}

const TS_SWAPS = [
  [/\.js$/, ".ts"], [/\.jsx$/, ".tsx"], [/\.mjs$/, ".mts"], [/\.cjs$/, ".cts"],
];

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      // TS projects import "./x.js" (or extensionless "./x") while the file on
      // disk is x.ts — retry with TypeScript-flavoured candidates.
      if (!specifier.startsWith(".") && !specifier.startsWith("file:")) throw error;
      const parentPath = context.parentURL ? fileURLToPath(context.parentURL) : root;
      const base = path.resolve(path.dirname(parentPath), specifier.replace(/^file:\/\//, ""));
      const candidates = [];
      for (const [pattern, replacement] of TS_SWAPS) {
        if (pattern.test(base)) candidates.push(base.replace(pattern, replacement));
      }
      candidates.push(`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"));
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
      throw error;
    }
  },

  load(url, context, nextLoad) {
    const filePath = projectFileFromUrl(url);
    if (!filePath) return nextLoad(url, context);

    let format;
    let source;
    try {
      const original = nextLoad(url, context);
      format = original.format;
      source = original.source;
    } catch {
      // Node refuses unknown extensions (.ts) — load it ourselves as ESM.
      format = "module";
      source = null;
    }
    if (source == null) source = fs.readFileSync(filePath, "utf8");
    if (typeof source !== "string") source = Buffer.from(source).toString("utf8");
    if (format === "builtin" || format === "json" || format === "wasm") {
      return nextLoad(url, context);
    }
    if (path.extname(filePath).startsWith(".ts") || path.extname(filePath) === ".tsx") {
      format = format === "commonjs" ? "commonjs" : "module";
    }

    const instrumented = instrumentSource(source, {
      filename: filePath,
      relativeFile: path.relative(root, filePath),
    });
    return { format: format || "module", source: instrumented, shortCircuit: true };
  },
});

// ----- invoke the target ----------------------------------------------------------

process.on("uncaughtException", (error) => {
  emit({ kind: "error", message: `Uncaught exception: ${error?.message || error}` });
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  emit({ kind: "error", message: `Unhandled rejection: ${reason?.message || reason}` });
  process.exit(1);
});

try {
  const targetPath = path.resolve(root, relativeFile);
  if (!targetPath.startsWith(root + path.sep)) {
    throw new Error("Target file must be inside the repository root.");
  }
  const mod = await import(pathToFileURL(targetPath).href);
  const fn =
    mod[fnName] ??
    (mod.default && typeof mod.default === "object" ? mod.default[fnName] : undefined) ??
    (fnName === "default" ? mod.default : undefined);

  if (typeof fn !== "function") {
    const exported = Object.keys(mod).join(", ") || "(none)";
    throw new Error(`"${fnName}" is not an exported function of ${relativeFile}. Exports: ${exported}`);
  }

  let result = fn(...callArgs);
  if (result && typeof result.then === "function") result = await result;
  emit({ kind: "done", result: safe(result) });
  process.exit(0);
} catch (error) {
  emit({ kind: "error", message: error?.message || String(error) });
  process.exit(1);
}
