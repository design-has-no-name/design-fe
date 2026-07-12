#!/usr/bin/env node
// Runs one function from a user project with tracing probes installed.
// Spawned by the server as:
//   node harness.mjs --root /abs/repo --file src/orders.ts --fn placeOrder --args '[{"cartId":"c1"}]'
// Trace events (runner/protocol.md) go to FF_TRACE_FD (default 3); the user
// program's own stdout/stderr are untouched.

import path from "node:path";
import {
  createEmitter,
  fatalHandlers,
  findTargetFunction,
  installHooks,
  installProbes,
  pathToFileURL,
  resolveTargetPath,
  safe,
} from "./probes.mjs";

const argv = process.argv.slice(2);
const readArg = (flag) => {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
};

const root = path.resolve(readArg("--root") || process.cwd());
const relativeFile = readArg("--file");
const fnName = readArg("--fn");
const callArgs = JSON.parse(readArg("--args") || "[]");

const emit = createEmitter();
installProbes({ emit });
installHooks({ root });
fatalHandlers(emit);

try {
  const targetPath = resolveTargetPath(root, relativeFile);
  const mod = await import(pathToFileURL(targetPath).href);
  const fn = findTargetFunction(mod, fnName, relativeFile);

  if (!fn) {
    const exported = Object.keys(mod).join(", ") || "(none)";
    throw new Error(`"${fnName}" is not a function in ${relativeFile}. Exports: ${exported}`);
  }

  let result = fn(...callArgs);
  if (result && typeof result.then === "function") result = await result;
  emit({ kind: "done", result: safe(result) });
  process.exit(0);
} catch (error) {
  emit({ kind: "error", message: error?.message || String(error) });
  process.exit(1);
}
