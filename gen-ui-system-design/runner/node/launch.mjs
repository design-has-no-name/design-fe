#!/usr/bin/env node
// Starts the project's OWN entry point (a server, a worker, a job) with the
// tracing probes installed, then stays alive streaming events while real
// traffic flows through it.
//
//   node launch.mjs --root /abs/repo --entry src/index.ts -- --port 3000
//
// This is the richer sibling of live attach: because we instrument on load
// instead of breakpointing, we capture return values, durations, and
// per-invocation grouping — at the cost of restarting the app through us.

import path from "node:path";
import {
  createEmitter,
  fatalHandlers,
  installHooks,
  installProbes,
  pathToFileURL,
  resolveTargetPath,
} from "./probes.mjs";

const argv = process.argv.slice(2);
const separator = argv.indexOf("--");
const ownArgs = separator === -1 ? argv : argv.slice(0, separator);
const appArgs = separator === -1 ? [] : argv.slice(separator + 1);

const readArg = (flag) => {
  const index = ownArgs.indexOf(flag);
  return index >= 0 ? ownArgs[index + 1] : undefined;
};

const root = path.resolve(readArg("--root") || process.cwd());
const entry = readArg("--entry");

// The app should see its own argv, not ours.
process.argv = [process.argv[0], path.resolve(root, entry || ""), ...appArgs];

const emit = createEmitter({ maxEvents: Number(process.env.FF_MAX_EVENTS || 20000) });
installProbes({ emit, group: true }); // group: tag each invocation via async_hooks
installHooks({ root });
// A long-running app must survive its own errors the way it normally would;
// report them but let the process decide.
fatalHandlers(emit, { exit: false });

try {
  const entryPath = resolveTargetPath(root, entry);
  emit({ kind: "ready", entry, ts: Date.now() });
  await import(pathToFileURL(entryPath).href);
} catch (error) {
  emit({ kind: "error", message: error?.message || String(error) });
  process.exit(1);
}
