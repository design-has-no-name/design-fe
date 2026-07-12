// Shared instrumentation core for the Node runners.
//
// Two entry points use it:
//   harness.mjs — invoke one function and exit (trigger-from-UI runs)
//   launch.mjs  — start the project's own entry (a server, a worker) and keep
//                 streaming events while it serves real traffic
//
// It installs the probe globals, registers the module hooks that instrument
// every project file on load, and emits protocol events (runner/protocol.md).

import fs from "node:fs";
import path from "node:path";
import { createHook, executionAsyncId } from "node:async_hooks";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { instrumentSource } from "./instrument.mjs";

const SECRET_KEY = /secret|token|passw|api[_-]?key|authorization|credential|private[_-]?key/i;
const SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts"]);
const SKIP_SEGMENTS = /\/(node_modules|dist|build|coverage|\.venv|venv|vendor|\.git)\//;
const TS_SWAPS = [
  [/\.js$/, ".ts"], [/\.jsx$/, ".tsx"], [/\.mjs$/, ".mts"], [/\.cjs$/, ".cts"],
];

// ----- trace writer ------------------------------------------------------------

export function createEmitter({ maxEvents = Number(process.env.FF_MAX_EVENTS || 5000) } = {}) {
  const fd = Number(process.env.FF_TRACE_FD || 3);
  let target = fd;
  let count = 0;
  let truncated = false;

  return function emit(event) {
    if (truncated) return;
    count += 1;
    if (count > maxEvents) {
      truncated = true;
      event = { kind: "error", message: `Trace truncated after ${maxEvents} events.` };
    }
    const line = `${JSON.stringify(event)}\n`;
    try {
      fs.writeSync(target, line);
    } catch {
      target = 2; // running outside the server: fall back to stderr
      try { fs.writeSync(target, line); } catch { /* give up quietly */ }
    }
  };
}

// ----- defensive value serialization ---------------------------------------------

export function safe(value, depth = 0, seen = new WeakSet()) {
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

// ----- invocation grouping --------------------------------------------------------
// Under a live server, several requests are in flight at once, so the synchronous
// call stack cannot say which invocation a call belongs to. async_hooks lets us
// carry a group id across await boundaries: a new group starts whenever a call
// enters with no group in its async context, and every async resource created
// beneath it inherits that id.

const groupByAsyncId = new Map();
let groupSeq = 0;
let hookEnabled = false;

function enableGrouping() {
  if (hookEnabled) return;
  hookEnabled = true;
  createHook({
    init(asyncId, _type, triggerAsyncId) {
      const inherited = groupByAsyncId.get(triggerAsyncId) ?? groupByAsyncId.get(executionAsyncId());
      if (inherited) groupByAsyncId.set(asyncId, inherited);
    },
    destroy(asyncId) {
      groupByAsyncId.delete(asyncId);
    },
  }).enable();
}

function currentGroup(isRoot) {
  const asyncId = executionAsyncId();
  let group = groupByAsyncId.get(asyncId);
  if (!group && isRoot) {
    groupSeq += 1;
    group = groupSeq;
    groupByAsyncId.set(asyncId, group);
    // Bound the map if destroy hooks never fire for some resources.
    if (groupByAsyncId.size > 20000) groupByAsyncId.clear();
  }
  return group ?? null;
}

// ----- probe globals ---------------------------------------------------------------

// Functions that are not exported are still traceable; the transform registers
// them here so a run can also *invoke* them by name.
const internalsByFile = new Map();

export function getInternals(relativeFile) {
  return internalsByFile.get(relativeFile) || null;
}

export function installProbes({ emit, group = false }) {
  if (group) enableGrouping();

  let seq = 0;
  const callStack = [];

  globalThis.__ffRegisterInternals = (file, map) => {
    internalsByFile.set(file, { ...(internalsByFile.get(file) || {}), ...map });
  };

  globalThis.__ffEnter = (file, line, fn, args) => {
    seq += 1;
    const frame = { seq, start: performance.now() };
    const event = {
      kind: "call",
      seq,
      parentSeq: callStack.at(-1)?.seq ?? null,
      ts: Date.now(),
      file,
      line,
      fn,
      args: safe(args),
    };
    if (group) {
      const groupId = currentGroup(callStack.length === 0);
      if (groupId) {
        event.group = groupId;
        frame.group = groupId;
      }
    }
    emit(event);
    callStack.push(frame);
    return frame;
  };

  globalThis.__ffRet = (frame, value) => {
    if (frame && !frame.returned) {
      frame.returned = true;
      emit({
        kind: "return",
        of: frame.seq,
        ...(frame.group ? { group: frame.group } : {}),
        result: safe(value),
        durationMs: Math.round((performance.now() - frame.start) * 100) / 100,
      });
    }
    return value;
  };

  globalThis.__ffThrow = (frame, error) => {
    if (frame && !frame.returned) {
      frame.returned = true;
      emit({
        kind: "throw",
        of: frame.seq,
        ...(frame.group ? { group: frame.group } : {}),
        error: safe(error),
      });
    }
  };

  globalThis.__ffExit = (frame) => {
    if (frame && !frame.returned) {
      // Fell off the end of the body (implicit undefined return).
      frame.returned = true;
      emit({
        kind: "return",
        of: frame.seq,
        ...(frame.group ? { group: frame.group } : {}),
        result: "[undefined]",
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
}

// ----- tsconfig path aliases --------------------------------------------------------

function stripJsonComments(text) {
  return text
    .replace(/\\"|"(?:\\"|[^"])*"|(\/\/.*|\/\*[\s\S]*?\*\/)/g, (match, comment) =>
      comment ? "" : match
    )
    .replace(/,(\s*[}\]])/g, "$1");
}

function readTsconfigPaths(root, depth = 0) {
  const file = path.join(root, "tsconfig.json");
  if (depth > 3 || !fs.existsSync(file)) return { baseUrl: root, paths: {} };
  try {
    const config = JSON.parse(stripJsonComments(fs.readFileSync(file, "utf8")));
    const options = config.compilerOptions || {};
    const baseUrl = path.resolve(root, options.baseUrl || ".");
    return { baseUrl, paths: options.paths || {} };
  } catch {
    return { baseUrl: root, paths: {} };
  }
}

// "@app/*": ["src/*"]  =>  candidate absolute paths for a specifier
function aliasCandidates(specifier, { baseUrl, paths }) {
  const out = [];
  for (const [pattern, targets] of Object.entries(paths || {})) {
    const starIndex = pattern.indexOf("*");
    if (starIndex === -1) {
      if (pattern !== specifier) continue;
      for (const target of targets) out.push(path.resolve(baseUrl, target));
      continue;
    }
    const prefix = pattern.slice(0, starIndex);
    const suffix = pattern.slice(starIndex + 1);
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
    const middle = specifier.slice(prefix.length, specifier.length - suffix.length || undefined);
    for (const target of targets) {
      out.push(path.resolve(baseUrl, target.replace("*", middle)));
    }
  }
  return out;
}

function existingFile(base) {
  const candidates = [base];
  for (const [pattern, replacement] of TS_SWAPS) {
    if (pattern.test(base)) candidates.push(base.replace(pattern, replacement));
  }
  candidates.push(
    `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}.js`, `${base}.mjs`, `${base}.cjs`,
    path.join(base, "index.ts"), path.join(base, "index.tsx"), path.join(base, "index.js")
  );
  return candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

// ----- module hooks -------------------------------------------------------------------

export function installHooks({ root }) {
  const tsconfig = readTsconfigPaths(root);

  const projectFileFromUrl = (url) => {
    if (!url.startsWith("file:")) return null;
    let filePath;
    try {
      filePath = fileURLToPath(url);
    } catch {
      return null;
    }
    if (!filePath.startsWith(root + path.sep)) return null;
    if (SKIP_SEGMENTS.test(filePath)) return null;
    if (!SOURCE_EXTENSIONS.has(path.extname(filePath))) return null;
    return filePath;
  };

  registerHooks({
    resolve(specifier, context, nextResolve) {
      // tsconfig "paths" aliases (e.g. "@app/orders") resolve before Node tries
      // — Node would treat them as bare package specifiers and fail.
      if (!specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.startsWith("file:")) {
        for (const candidate of aliasCandidates(specifier, tsconfig)) {
          const found = existingFile(candidate);
          if (found) return { url: pathToFileURL(found).href, shortCircuit: true };
        }
      }

      try {
        return nextResolve(specifier, context);
      } catch (error) {
        // TS projects import "./x.js" (or extensionless "./x") while the file on
        // disk is x.ts — retry with TypeScript-flavoured candidates.
        if (!specifier.startsWith(".") && !specifier.startsWith("file:")) throw error;
        const parentPath = context.parentURL ? fileURLToPath(context.parentURL) : root;
        const base = path.resolve(path.dirname(parentPath), specifier.replace(/^file:\/\//, ""));
        const found = existingFile(base);
        if (found) return { url: pathToFileURL(found).href, shortCircuit: true };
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
        // Node refuses unknown extensions (.ts) — load it ourselves.
        format = null;
        source = null;
      }
      if (format === "builtin" || format === "json" || format === "wasm") {
        return nextLoad(url, context);
      }
      if (source == null) source = fs.readFileSync(filePath, "utf8");
      if (typeof source !== "string") source = Buffer.from(source).toString("utf8");

      const extension = path.extname(filePath);
      if (!format) {
        // .ts inherits the module system of its .js twin: .cts/.mts are explicit,
        // otherwise fall back to how the file itself is written.
        if (extension === ".cts") format = "commonjs";
        else if (extension === ".mts") format = "module";
        else format = /\b(require\(|module\.exports|exports\.)/.test(source) && !/^\s*(import|export)\s/m.test(source)
          ? "commonjs"
          : "module";
      }

      const instrumented = instrumentSource(source, {
        filename: filePath,
        relativeFile: path.relative(root, filePath),
      });
      return { format, source: instrumented, shortCircuit: true };
    },
  });
}

export function fatalHandlers(emit, { exit = true } = {}) {
  process.on("uncaughtException", (error) => {
    emit({ kind: "error", message: `Uncaught exception: ${error?.message || error}` });
    if (exit) process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    emit({ kind: "error", message: `Unhandled rejection: ${reason?.message || reason}` });
    if (exit) process.exit(1);
  });
}

export function resolveTargetPath(root, relativeFile) {
  const targetPath = path.resolve(root, relativeFile);
  if (!targetPath.startsWith(root + path.sep)) {
    throw new Error("Target file must be inside the repository root.");
  }
  return targetPath;
}

// Find the requested function among a module's exports, its default object, or
// (for functions the module keeps private) the internals the transform registered.
export function findTargetFunction(mod, fnName, relativeFile) {
  const candidate =
    mod?.[fnName] ??
    (mod?.default && typeof mod.default === "object" ? mod.default[fnName] : undefined) ??
    (fnName === "default" ? mod?.default : undefined) ??
    getInternals(relativeFile)?.[fnName];
  return typeof candidate === "function" ? candidate : null;
}

export { pathToFileURL };
