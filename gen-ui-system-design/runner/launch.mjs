// Server-side manager for harness-launched apps (Mode C).
//
// Spawns the project's entry point through runner/node/launch.mjs, keeps the
// process alive, and fans its trace events out to SSE subscribers. Unlike live
// attach, these events carry return values, durations, and an invocation
// `group` id — so a single request can be replayed on the canvas on its own.

import path from "node:path";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";

const MAX_BUFFERED_EVENTS = 4000;

let sessionCounter = 0;
const sessions = new Map();

export function getLaunchSession(id) {
  return sessions.get(id) || null;
}

export function launchSessionSummary(session) {
  return {
    sessionId: session.id,
    status: session.status,
    entry: session.entry,
    pid: session.child.pid,
    hits: session.events.filter((event) => event.kind === "call").length,
    groups: session.groups.size,
    stdout: session.stdout.slice(-2000),
    stderr: session.stderr.slice(-2000),
    exitCode: session.exitCode,
  };
}

export function startLaunchSession({ root, entry, args = [], env = {}, nodePath = process.execPath }) {
  const runnerPath = path.join(path.dirname(new URL(import.meta.url).pathname), "node", "launch.mjs");
  const commandArgs = [runnerPath, "--root", root, "--entry", entry];
  if (args.length) commandArgs.push("--", ...args);

  const child = spawn(nodePath, commandArgs, {
    cwd: root,
    env: { ...process.env, ...env, FF_TRACE_FD: "3" },
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });

  sessionCounter += 1;
  const session = {
    id: `launch-${sessionCounter}`,
    root,
    entry,
    child,
    status: "starting",
    events: [],
    groups: new Set(),
    stdout: "",
    stderr: "",
    exitCode: null,
    emitter: new EventEmitter(),
  };
  session.emitter.setMaxListeners(50);

  child.stdout.on("data", (chunk) => {
    session.stdout = (session.stdout + chunk).slice(-20000);
  });
  child.stderr.on("data", (chunk) => {
    session.stderr = (session.stderr + chunk).slice(-20000);
  });

  let buffer = "";
  child.stdio[3].on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.kind === "ready") {
        session.status = "running";
        session.emitter.emit("status", "running");
        continue;
      }
      if (event.group) session.groups.add(event.group);
      session.events.push(event);
      if (session.events.length > MAX_BUFFERED_EVENTS) session.events.shift();
      session.emitter.emit("event", event);
    }
  });

  child.on("exit", (code) => {
    session.status = "exited";
    session.exitCode = code;
    session.emitter.emit("status", "exited");
  });
  child.on("error", (error) => {
    session.stderr += String(error);
    session.status = "exited";
    session.emitter.emit("status", "exited");
  });

  sessions.set(session.id, session);
  return session;
}

export function stopLaunchSession(id) {
  const session = sessions.get(id);
  if (!session) return false;
  sessions.delete(id);
  try {
    session.child.kill("SIGTERM");
    setTimeout(() => {
      try {
        session.child.kill("SIGKILL");
      } catch {
        // already gone
      }
    }, 2000).unref();
  } catch {
    // already gone
  }
  session.status = "stopped";
  session.emitter.emit("status", "stopped");
  return true;
}
