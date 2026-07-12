// Client for the local scanner/chat server (server.js).

export const codebaseApiBase =
  import.meta.env.VITE_CODEBASE_API_BASE || "http://localhost:4000";

async function post(endpoint, body) {
  const response = await fetch(`${codebaseApiBase}${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Local scanner request failed.");
  }
  return data;
}

export const api = {
  config: async () => {
    const response = await fetch(`${codebaseApiBase}/api/codebase/config`);
    return response.ok ? response.json() : null;
  },
  inspect: (path) => post("/api/codebase/inspect", { path }),
  discover: ({ path, branch, query }) => post("/api/codebase/discover", { path, branch, query }),
  scan: ({ path, branch, query, flowIds, focusSymbol }) =>
    post("/api/codebase/scan", { path, branch, query, flowIds, focusSymbol }),
  chat: ({ path, branch, messages }) => post("/api/chat", { path, branch, messages }),
  run: ({ path, branch, file, fn, args, timeoutMs }) =>
    post("/api/run", { path, branch, file, fn, args, timeoutMs, confirm: true }),
  attachStart: ({ path, branch, inspectUrl, symbolIds }) =>
    post("/api/attach/start", { path, branch, inspectUrl, symbolIds }),
  attachStop: (sessionId) => post("/api/attach/stop", { sessionId }),
  attachEventsUrl: (sessionId) =>
    `${codebaseApiBase}/api/attach/events?sessionId=${encodeURIComponent(sessionId)}`,

  launchStart: ({ path, branch, entry, args }) =>
    post("/api/launch/start", { path, branch, entry, args, confirm: true }),
  launchStop: (sessionId) => post("/api/launch/stop", { sessionId }),
  launchEventsUrl: (sessionId) =>
    `${codebaseApiBase}/api/launch/events?sessionId=${encodeURIComponent(sessionId)}`,

  design: ({ instruction, document, path, branch, ground }) =>
    post("/api/design", { instruction, document, path, branch, ground }),
};
