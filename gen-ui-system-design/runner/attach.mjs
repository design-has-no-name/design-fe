// Live attach (Mode B): connect to a running Node process started with
// --inspect, plant logpoint-style breakpoints at the entry of indexed
// functions, capture arguments on every hit, resume immediately, and stream
// protocol events (runner/protocol.md) to subscribers. No code is modified;
// the process pauses only for the microseconds it takes to read one frame.

import path from "node:path";
import { EventEmitter } from "node:events";

const SECRET_KEY = /secret|token|passw|api[_-]?key|authorization|credential|private[_-]?key/i;
const MAX_BUFFERED_EVENTS = 1000;

let sessionCounter = 0;
const sessions = new Map();

export function getAttachSession(id) {
  return sessions.get(id) || null;
}

function coercePreviewValue(property) {
  if (property.type === "number") return Number(property.value);
  if (property.type === "boolean") return property.value === "true";
  if (property.type === "undefined") return "[undefined]";
  if (property.type === "object" && property.value === "null") return null;
  return property.value ?? `[${property.type}]`;
}

// Shallow render of a CDP RemoteObject using its generated preview. Live
// capture trades depth for speed — one getProperties round trip per hit.
function renderRemote(remote) {
  if (!remote) return null;
  if (remote.type === "undefined") return "[undefined]";
  if ("value" in remote) return remote.value;
  if (remote.preview) {
    if (remote.preview.subtype === "array") {
      return (remote.preview.properties || []).map(coercePreviewValue);
    }
    const out = {};
    for (const property of remote.preview.properties || []) {
      out[property.name] = SECRET_KEY.test(property.name) ? "•••" : coercePreviewValue(property);
    }
    if (remote.preview.overflow) out["…"] = "more";
    return out;
  }
  return remote.description || `[${remote.type}]`;
}

function relativeFromScriptUrl(url, root) {
  if (!url) return null;
  let filePath = url;
  if (filePath.startsWith("file://")) {
    try {
      filePath = decodeURIComponent(new URL(filePath).pathname);
    } catch {
      return null;
    }
  }
  if (!filePath.startsWith(root + path.sep)) return null;
  return path.relative(root, filePath);
}

function findParentSymbol(session, callFrames) {
  for (const frame of (callFrames || []).slice(1)) {
    // Node often leaves frame.url empty and identifies frames by scriptId.
    const url = frame.url || session.scriptUrlById.get(frame.location?.scriptId) || "";
    const relative = relativeFromScriptUrl(url, session.root);
    if (!relative) continue;
    const line = (frame.location?.lineNumber ?? -2) + 1;
    for (const symbol of session.symbolsByFile.get(relative) || []) {
      if (line >= symbol.line && line <= (symbol.endLine || symbol.line + 2)) return symbol.id;
    }
  }
  return null;
}

// Objects are expanded a couple of levels deep — enough to see a request body or
// a cart — under a hard budget of round trips so a hot path is never slowed to a
// crawl. Beyond the budget we fall back to the object's one-level preview.
const MAX_EXPAND_DEPTH = Number(process.env.FF_ATTACH_DEPTH || 2);
const MAX_EXPAND_CALLS = Number(process.env.FF_ATTACH_EXPANSIONS || 24);

async function expandRemote(session, remote, depth, budget) {
  if (!remote) return null;
  if (remote.type !== "object" || !remote.objectId || remote.subtype === "null") {
    return renderRemote(remote);
  }
  if (depth >= MAX_EXPAND_DEPTH || budget.calls >= MAX_EXPAND_CALLS) {
    return renderRemote(remote);
  }

  budget.calls += 1;
  let properties;
  try {
    ({ result: properties } = await session.send("Runtime.getProperties", {
      objectId: remote.objectId,
      ownProperties: true,
      generatePreview: true,
    }));
  } catch {
    return renderRemote(remote);
  }

  const isArray = remote.subtype === "array";
  const out = isArray ? [] : {};
  let count = 0;
  for (const property of properties || []) {
    if (property.name === "__proto__" || property.name === "length") continue;
    if (count >= 24) {
      if (!isArray) out["…"] = "more";
      break;
    }
    count += 1;
    if (SECRET_KEY.test(property.name)) {
      if (isArray) out.push("•••");
      else out[property.name] = "•••";
      continue;
    }
    const value = await expandRemote(session, property.value, depth + 1, budget);
    if (isArray) out.push(value);
    else out[property.name] = value;
  }
  return out;
}

async function captureArgs(session, frame, symbol) {
  const local = frame?.scopeChain?.find((scope) => scope.type === "local");
  if (!local?.object?.objectId) return {};
  const { result } = await session.send("Runtime.getProperties", {
    objectId: local.object.objectId,
    ownProperties: true,
    generatePreview: true,
  });
  const wanted = new Set((symbol.params || []).map((param) => param.name));
  const budget = { calls: 0 };
  const args = {};
  for (const property of result || []) {
    if (wanted.size && !wanted.has(property.name)) continue;
    args[property.name] = SECRET_KEY.test(property.name)
      ? "•••"
      : await expandRemote(session, property.value, 0, budget);
  }
  return args;
}

async function handlePaused(session, params) {
  try {
    const symbol = (params.hitBreakpoints || [])
      .map((id) => session.probesByBreakpoint.get(id))
      .find(Boolean);
    if (!symbol) return;

    const frame = params.callFrames?.[0];
    const args = await captureArgs(session, frame, symbol);
    session.seq += 1;
    const event = {
      kind: "call",
      seq: session.seq,
      parentSeq: null,
      parentSymbolId: findParentSymbol(session, params.callFrames),
      ts: Date.now(),
      file: symbol.file,
      line: symbol.line,
      fn: symbol.name,
      args,
      symbolId: symbol.id,
    };
    session.events.push(event);
    if (session.events.length > MAX_BUFFERED_EVENTS) session.events.shift();
    session.emitter.emit("event", event);
  } catch {
    // Never let a capture failure keep the target process paused.
  } finally {
    try {
      await session.send("Debugger.resume");
    } catch {
      // Socket closed mid-resume — the session teardown handles it.
    }
  }
}

export async function startAttachSession({ root, inspectUrl = "http://127.0.0.1:9229", symbols }) {
  if (!symbols?.length) throw new Error("No functions to probe — load a flow on the canvas first.");

  let targets;
  try {
    const response = await fetch(new URL("/json/list", inspectUrl));
    targets = await response.json();
  } catch {
    throw new Error(
      `No inspector at ${inspectUrl}. Start your app with: node --inspect your-entry.js (or --inspect=127.0.0.1:<port>).`
    );
  }
  const target = targets.find((item) => item.webSocketDebuggerUrl);
  if (!target) throw new Error("The inspector has no debuggable target (is another debugger already attached?).");

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("Could not connect to the inspector WebSocket."));
  });

  sessionCounter += 1;
  const session = {
    id: `attach-${sessionCounter}`,
    root,
    inspectUrl,
    target: target.title || target.url || "",
    ws,
    status: "attaching",
    probesByBreakpoint: new Map(),
    symbolsByFile: new Map(),
    scriptUrlById: new Map(),
    events: [],
    seq: 0,
    probed: 0,
    failed: [],
    emitter: new EventEmitter(),
    pending: new Map(),
    messageId: 0,
  };
  session.emitter.setMaxListeners(50);

  session.send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      session.messageId += 1;
      session.pending.set(session.messageId, { resolve, reject });
      ws.send(JSON.stringify({ id: session.messageId, method, params }));
    });

  ws.onmessage = (message) => {
    let data;
    try {
      data = JSON.parse(message.data);
    } catch {
      return;
    }
    if (data.id) {
      const pending = session.pending.get(data.id);
      if (pending) {
        session.pending.delete(data.id);
        if (data.error) pending.reject(new Error(data.error.message));
        else pending.resolve(data.result);
      }
      return;
    }
    if (data.method === "Debugger.scriptParsed" && data.params?.url) {
      session.scriptUrlById.set(data.params.scriptId, data.params.url);
    }
    if (data.method === "Debugger.paused") void handlePaused(session, data.params);
  };
  ws.onclose = () => {
    session.status = "closed";
    session.emitter.emit("status", "closed");
  };

  await session.send("Runtime.enable");
  await session.send("Debugger.enable");

  for (const symbol of symbols) {
    if (!session.symbolsByFile.has(symbol.file)) session.symbolsByFile.set(symbol.file, []);
    session.symbolsByFile.get(symbol.file).push(symbol);

    const absolute = path.join(root, symbol.file);
    const escaped = absolute.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    try {
      const result = await session.send("Debugger.setBreakpointByUrl", {
        lineNumber: Math.max(0, symbol.line - 1),
        urlRegex: `.*${escaped}$`,
      });
      session.probesByBreakpoint.set(result.breakpointId, symbol);
      if (result.locations?.length) session.probed += 1;
      else session.failed.push(symbol.qualifiedName); // module not loaded (yet) — resolves lazily
    } catch (error) {
      session.failed.push(`${symbol.qualifiedName}: ${error.message}`);
    }
  }

  session.status = "recording";
  sessions.set(session.id, session);
  return session;
}

export async function stopAttachSession(id) {
  const session = sessions.get(id);
  if (!session) return false;
  sessions.delete(id);
  try {
    await session.send("Debugger.disable");
  } catch {
    // already gone
  }
  try {
    session.ws.close();
  } catch {
    // already closed
  }
  session.status = "stopped";
  session.emitter.emit("status", "stopped");
  return true;
}

export function attachSessionSummary(session) {
  return {
    sessionId: session.id,
    status: session.status,
    target: session.target,
    probed: session.probed,
    pending: session.probesByBreakpoint.size - session.probed,
    failed: session.failed.slice(0, 10),
    hits: session.seq,
  };
}
