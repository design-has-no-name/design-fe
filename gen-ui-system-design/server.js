import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  chatRepository,
  discoverRepositoryFlows,
  executeChatAction,
  getSymbols,
  inspectRepository,
  mapTraceEvents,
  scanRepository,
  scannerConfig,
} from "./scanner/index.js";
import {
  attachSessionSummary,
  getAttachSession,
  startAttachSession,
  stopAttachSession,
} from "./runner/attach.mjs";
import {
  getLaunchSession,
  launchSessionSummary,
  startLaunchSession,
  stopLaunchSession,
} from "./runner/launch.mjs";
import { applyOperations, buildDesignPrompt } from "./design/agent.js";

dotenv.config();

const app = express();

app.use(cors({
  origin(origin, callback) {
    const allowed = !origin
      || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
      || String(process.env.CODEBASE_ALLOWED_ORIGINS || "").split(",").includes(origin);
    callback(allowed ? null : new Error("Origin is not allowed by the local scanner."), allowed);
  },
}));
app.use(express.json({ limit: "1mb" }));

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || "127.0.0.1";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

function logSection(title, value) {
  console.log(`\n[generate-flow] ${title}`);
  console.log(value);
}

function buildPrompt({ message, currentNodes, currentEdges }) {
  return `
You are a realistic cloud system design diagram generator for a React Flow app.

The user will ask for a system design diagram or ask you to modify the current diagram.

Return ONLY valid JSON.
Do not return markdown.
Do not explain anything.

The JSON shape must be:

{
  "nodes": [
    {
      "id": "unique-string",
      "type": "system",
      "position": { "x": 100, "y": 100 },
      "data": {
        "label": "Node Label",
        "kicker": "Client | Edge | Cloud | Container | Service | Database | Cache | Queue | Worker | Storage | External | Observability | Security",
        "kind": "client | edge | cloud | container | service | database | cache | queue | worker | storage | external | observability | security",
        "icon": "browser | mobile | cloud | container | api | database | cache | queue | worker | bucket | shield | globe | monitor | lock",
        "description": "One short sentence explaining the responsibility",
        "zone": "Public Internet | Cloud Region | VPC | Kubernetes Cluster | Data Layer | Third Party"
      }
    }
  ],
  "edges": [
    {
      "id": "edge-unique-string",
      "source": "source-node-id",
      "target": "target-node-id",
      "label": "short data flow label",
      "animated": true
    }
  ]
}

Rules:
- Use React Flow compatible nodes and edges.
- Use only the "system" node type.
- Create realistic system design diagrams, not toy diagrams.
- Prefer 10 to 18 nodes unless the user asks for something tiny.
- Include real architecture layers where useful:
  - User/client layer
  - Edge layer: DNS, CDN, WAF, Load Balancer
  - Cloud/VPC boundary
  - Compute layer: API Gateway, services, containers, Kubernetes pods
  - Data layer: PostgreSQL, MySQL, MongoDB, Redis, object storage, search index
  - Async layer: queue, event bus, workers
  - External services: payment, email, maps, auth provider
  - Observability: logs, metrics, tracing
  - Security: auth, IAM, rate limiting, secrets, firewall
- Use specialized labels, not generic labels.
  Bad: "API Server"
  Good: "Order API", "Checkout Service", "Redirect Service"
- Use edge labels to describe the actual flow:
  Bad: "HTTP"
  Good: "Create order", "Validate token", "Publish order.created"
- Layout rules:
  - Place clients far left around x=40.
  - Place edge/network nodes around x=260.
  - Place cloud/VPC/container nodes around x=500.
  - Place services around x=750.
  - Place data systems around x=1050.
  - Place queues/workers lower, around y=450 to y=700.
  - Place observability/security nodes near the bottom or top.
- Use y positions to separate flows:
  - Read/request path near y=120 to y=280.
  - Write/transaction path near y=300 to y=460.
  - Async/background path near y=520 to y=680.
- If the user asks to modify the diagram:
  - Preserve useful existing nodes.
  - Add, remove, or relabel only what is needed.
  - Keep node ids stable when possible.
  - Still return the complete updated "nodes" and "edges" arrays.
- Do not include comments.
- Do not include code fences.
- Do not include extra keys outside "nodes" and "edges".

User message:
${message}

Current nodes:
${JSON.stringify(currentNodes || [], null, 2)}

Current edges:
${JSON.stringify(currentEdges || [], null, 2)}
`;
}

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) {
      throw new Error("Gemini did not return JSON.");
    }

    return JSON.parse(match[0]);
  }
}

function validateFlow(flow) {
  if (!flow || !Array.isArray(flow.nodes) || !Array.isArray(flow.edges)) {
    throw new Error("Invalid flow format.");
  }

  const normalizedNodes = flow.nodes.map((node, index) => {
    const label = String(node.data?.label || node.label || `Node ${index + 1}`);
    const kind = inferKind(node.data?.kind, label);

    return {
      id: String(node.id || `node-${index}`),
      type: "system",
      position: {
        x: Number(node.position?.x ?? index * 240),
        y: Number(node.position?.y ?? 120),
      },
      data: {
        label,
        kicker: String(node.data?.kicker || inferKicker(kind, label)),
        kind,
        icon: String(node.data?.icon || inferIcon(kind, label)),
        zone: String(node.data?.zone || inferZone(kind, label)),
        description: String(
          node.data?.description ||
            `Supports ${label.toLowerCase()} in the system architecture.`
        ),
      },
    };
  });

  const nodeIds = new Set(normalizedNodes.map((node) => node.id));

  const normalizedEdges = flow.edges
    .filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target))
    .map((edge, index) => ({
      id: String(edge.id || `edge-${index}`),
      source: String(edge.source),
      target: String(edge.target),
      label: edge.label ? String(edge.label) : undefined,
      animated: Boolean(edge.animated ?? true),
    }));

  return { nodes: normalizedNodes, edges: normalizedEdges };
}

function inferKind(kind, label) {
  const allowedKinds = [
    "client",
    "edge",
    "cloud",
    "container",
    "service",
    "database",
    "cache",
    "queue",
    "worker",
    "storage",
    "external",
    "observability",
    "security",
  ];

  const normalizedKind = String(kind || "").toLowerCase();

  if (allowedKinds.includes(normalizedKind)) {
    return normalizedKind;
  }

  const text = String(label || "").toLowerCase();

  if (
    text.includes("client") ||
    text.includes("browser") ||
    text.includes("mobile") ||
    text.includes("web app") ||
    text.includes("frontend") ||
    text.includes("customer app") ||
    text.includes("vendor app") ||
    text.includes("driver app")
  ) {
    return "client";
  }

  if (
    text.includes("cdn") ||
    text.includes("dns") ||
    text.includes("waf") ||
    text.includes("load balancer") ||
    text.includes("edge")
  ) {
    return "edge";
  }

  if (
    text.includes("cloud") ||
    text.includes("region") ||
    text.includes("vpc") ||
    text.includes("subnet")
  ) {
    return "cloud";
  }

  if (
    text.includes("kubernetes") ||
    text.includes("k8s") ||
    text.includes("pod") ||
    text.includes("container") ||
    text.includes("docker") ||
    text.includes("cluster")
  ) {
    return "container";
  }

  if (
    text.includes("db") ||
    text.includes("database") ||
    text.includes("postgres") ||
    text.includes("postgresql") ||
    text.includes("mysql") ||
    text.includes("mongodb") ||
    text.includes("dynamodb") ||
    text.includes("cassandra")
  ) {
    return "database";
  }

  if (
    text.includes("redis") ||
    text.includes("cache") ||
    text.includes("memcached")
  ) {
    return "cache";
  }

  if (
    text.includes("queue") ||
    text.includes("kafka") ||
    text.includes("rabbitmq") ||
    text.includes("sqs") ||
    text.includes("event bus") ||
    text.includes("topic") ||
    text.includes("stream")
  ) {
    return "queue";
  }

  if (
    text.includes("worker") ||
    text.includes("processor") ||
    text.includes("consumer") ||
    text.includes("job") ||
    text.includes("background")
  ) {
    return "worker";
  }

  if (
    text.includes("s3") ||
    text.includes("bucket") ||
    text.includes("blob") ||
    text.includes("object storage") ||
    text.includes("file storage") ||
    text.includes("media storage")
  ) {
    return "storage";
  }

  if (
    text.includes("stripe") ||
    text.includes("paystack") ||
    text.includes("twilio") ||
    text.includes("sendgrid") ||
    text.includes("mapbox") ||
    text.includes("google maps") ||
    text.includes("third-party") ||
    text.includes("external") ||
    text.includes("provider")
  ) {
    return "external";
  }

  if (
    text.includes("log") ||
    text.includes("metric") ||
    text.includes("trace") ||
    text.includes("monitor") ||
    text.includes("observability") ||
    text.includes("prometheus") ||
    text.includes("grafana") ||
    text.includes("datadog") ||
    text.includes("opentelemetry")
  ) {
    return "observability";
  }

  if (
    text.includes("auth") ||
    text.includes("iam") ||
    text.includes("security") ||
    text.includes("token") ||
    text.includes("rate limit") ||
    text.includes("rate limiter") ||
    text.includes("firewall") ||
    text.includes("secret")
  ) {
    return "security";
  }

  return "service";
}

function inferKicker(kind, label) {
  const resolvedKind = inferKind(kind, label);

  return (
    {
      client: "Client",
      edge: "Edge Network",
      cloud: "Cloud Boundary",
      container: "Container Platform",
      service: "Service",
      database: "Database",
      cache: "Cache",
      queue: "Message Queue",
      worker: "Background Worker",
      storage: "Object Storage",
      external: "External Service",
      observability: "Observability",
      security: "Security",
    }[resolvedKind] || "Component"
  );
}

function inferIcon(kind, label) {
  const resolvedKind = inferKind(kind, label);
  const text = String(label || "").toLowerCase();

  if (text.includes("mobile")) return "mobile";
  if (
    text.includes("browser") ||
    text.includes("web") ||
    text.includes("frontend")
  ) {
    return "browser";
  }
  if (
    text.includes("bucket") ||
    text.includes("s3") ||
    text.includes("blob") ||
    text.includes("storage")
  ) {
    return "bucket";
  }
  if (text.includes("auth") || text.includes("iam")) return "lock";
  if (
    text.includes("waf") ||
    text.includes("firewall") ||
    text.includes("security")
  ) {
    return "shield";
  }

  return (
    {
      client: "browser",
      edge: "globe",
      cloud: "cloud",
      container: "container",
      service: "api",
      database: "database",
      cache: "cache",
      queue: "queue",
      worker: "worker",
      storage: "bucket",
      external: "globe",
      observability: "monitor",
      security: "shield",
    }[resolvedKind] || "api"
  );
}

function inferZone(kind, label) {
  const resolvedKind = inferKind(kind, label);
  const text = String(label || "").toLowerCase();

  if (text.includes("third-party") || resolvedKind === "external") {
    return "Third Party";
  }

  if (resolvedKind === "client") {
    return "Public Internet";
  }

  if (resolvedKind === "edge") {
    return "Edge Network";
  }

  if (resolvedKind === "cloud") {
    return "Cloud Region";
  }

  if (resolvedKind === "container" || text.includes("kubernetes")) {
    return "Kubernetes Cluster";
  }

  if (
    resolvedKind === "database" ||
    resolvedKind === "cache" ||
    resolvedKind === "storage"
  ) {
    return "Data Layer";
  }

  if (resolvedKind === "queue" || resolvedKind === "worker") {
    return "Async Layer";
  }

  if (resolvedKind === "observability") {
    return "Operations";
  }

  if (resolvedKind === "security") {
    return "Security Layer";
  }

  return "VPC";
}

function handleCodebaseError(res, error) {
  console.error(error);
  return res.status(error.status || 500).json({
    error: error.message || "Codebase scan failed.",
  });
}

app.get("/api/codebase/config", (_req, res) => {
  res.json(scannerConfig);
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/codebase/inspect", (req, res) => {
  try {
    return res.json(inspectRepository(req.body?.path));
  } catch (error) {
    return handleCodebaseError(res, error);
  }
});

app.post("/api/codebase/discover", (req, res) => {
  try {
    return res.json(discoverRepositoryFlows({
      inputPath: req.body?.path,
      branch: req.body?.branch,
      query: req.body?.query,
    }));
  } catch (error) {
    return handleCodebaseError(res, error);
  }
});

app.post("/api/codebase/scan", (req, res) => {
  try {
    return res.json(scanRepository({
      inputPath: req.body?.path,
      branch: req.body?.branch,
      query: req.body?.query,
      flowIds: req.body?.flowIds,
      focusSymbol: req.body?.focusSymbol,
    }));
  } catch (error) {
    return handleCodebaseError(res, error);
  }
});

// ----- Run a function with tracing ------------------------------------------------
// Spawns the per-language harness (runner/) in a child process with the
// project as cwd, collects trace events from fd 3, and maps them onto indexed
// symbol ids. Executes the user's real code — the client must send
// confirm: true, and runs are killed after timeoutMs.

const RUNNER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "runner");
const RUN_TIMEOUT_DEFAULT = 30000;
const RUN_TIMEOUT_MAX = 120000;
const NODE_RUN_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts"]);

// Prefer the project's own virtualenv over whatever python3 is on PATH.
function pythonFor(root) {
  if (process.env.FF_PYTHON) return process.env.FF_PYTHON;
  for (const candidate of [".venv/bin/python", "venv/bin/python", ".venv/Scripts/python.exe"]) {
    const absolute = path.join(root, candidate);
    if (fs.existsSync(absolute)) return absolute;
  }
  return "python3";
}

app.post("/api/run", async (req, res) => {
  try {
    const { path: repoPath, branch, file, fn, args = [], timeoutMs, confirm } = req.body || {};
    if (!confirm) {
      return res.status(400).json({
        error: "Set confirm: true — running executes the project's code with its real environment and side effects.",
      });
    }
    if (!repoPath || !file || !fn) {
      return res.status(400).json({ error: "path, file and fn are required." });
    }
    if (!Array.isArray(args)) {
      return res.status(400).json({ error: "args must be a JSON array (one entry per parameter)." });
    }

    const info = inspectRepository(repoPath);
    const root = info.rootPath;
    const absoluteTarget = path.resolve(root, file);
    if (!absoluteTarget.startsWith(root + path.sep)) {
      return res.status(400).json({ error: "file must be inside the repository." });
    }

    const extension = path.extname(file).toLowerCase();
    let command;
    let commandArgs;
    const harnessArgs = ["--root", root, "--file", file, "--fn", fn, "--args", JSON.stringify(args)];
    if (extension === ".py") {
      command = pythonFor(root);
      commandArgs = [path.join(RUNNER_DIR, "python", "harness.py"), ...harnessArgs];
    } else if (NODE_RUN_EXTENSIONS.has(extension)) {
      command = process.execPath;
      commandArgs = [path.join(RUNNER_DIR, "node", "harness.mjs"), ...harnessArgs];
    } else {
      return res.status(400).json({
        error: `Running ${extension} files is not supported yet — JS/TS and Python are (more language harnesses are planned; see runner/protocol.md).`,
      });
    }

    const child = spawn(command, commandArgs, {
      cwd: root,
      env: { ...process.env, FF_TRACE_FD: "3" },
      stdio: ["ignore", "pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let traceBuffer = "";
    const events = [];
    child.stdout.on("data", (chunk) => {
      if (stdout.length < 20000) stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 20000) stderr += chunk;
    });
    child.stdio[3].on("data", (chunk) => {
      traceBuffer += chunk;
      let newline;
      while ((newline = traceBuffer.indexOf("\n")) >= 0) {
        const line = traceBuffer.slice(0, newline).trim();
        traceBuffer = traceBuffer.slice(newline + 1);
        if (!line) continue;
        try {
          events.push(JSON.parse(line));
        } catch {
          // partial/garbled line — skip
        }
      }
    });

    let timedOut = false;
    const timeout = Math.min(Number(timeoutMs) || RUN_TIMEOUT_DEFAULT, RUN_TIMEOUT_MAX);
    const exitCode = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeout);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code ?? -1);
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        stderr += String(error);
        resolve(-1);
      });
    });

    let mappedEvents = events;
    try {
      mappedEvents = mapTraceEvents({ inputPath: root, branch, events }).events;
    } catch (error) {
      console.error("[run] could not map trace to symbols:", error.message);
    }

    return res.json({
      ok: exitCode === 0 && !timedOut,
      exitCode,
      timedOut,
      events: mappedEvents,
      stdout,
      stderr,
      done: events.find((event) => event.kind === "done") || null,
      error: timedOut
        ? `Run killed after ${timeout}ms.`
        : events.find((event) => event.kind === "error")?.message || null,
    });
  } catch (error) {
    return handleCodebaseError(res, error);
  }
});

// ----- Live attach (Mode B) --------------------------------------------------------
// Attach to a running Node process (started with --inspect), probe the
// functions currently on the canvas, and stream every hit over SSE.

app.post("/api/attach/start", async (req, res) => {
  try {
    const { path: repoPath, branch, inspectUrl, symbolIds } = req.body || {};
    if (!repoPath) return res.status(400).json({ error: "path is required." });

    const { rootPath, symbols } = getSymbols({
      inputPath: repoPath,
      branch,
      ids: Array.isArray(symbolIds) ? symbolIds : [],
    });
    const probes = symbols.slice(0, 60); // keep per-hit overhead sane
    const session = await startAttachSession({
      root: rootPath,
      inspectUrl: inspectUrl || undefined,
      symbols: probes,
    });
    return res.json(attachSessionSummary(session));
  } catch (error) {
    return handleCodebaseError(res, error);
  }
});

app.post("/api/attach/stop", async (req, res) => {
  const stopped = await stopAttachSession(req.body?.sessionId);
  return res.json({ stopped });
});

app.get("/api/attach/events", (req, res) => {
  const session = getAttachSession(String(req.query.sessionId || ""));
  if (!session) return res.status(404).json({ error: "No such attach session." });

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  const write = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);

  // Backlog first, then live events.
  for (const event of session.events) write(event);
  const onEvent = (event) => write(event);
  const onStatus = (status) => write({ kind: "status", status });
  session.emitter.on("event", onEvent);
  session.emitter.on("status", onStatus);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);

  req.on("close", () => {
    clearInterval(heartbeat);
    session.emitter.off("event", onEvent);
    session.emitter.off("status", onStatus);
  });
});

// ----- Design agent -------------------------------------------------------------------
// Generative counterpart to the chat: instead of explaining existing code, it
// creates and edits diagrams on the canvas. The model returns operations, not a
// whole document, and every operation is validated before it touches the canvas
// (see design/agent.js) — so a bad response can add nothing worse than nothing.

app.post("/api/design", async (req, res) => {
  try {
    const { instruction, document, path: repoPath, branch, ground } = req.body || {};
    if (!instruction || typeof instruction !== "string") {
      return res.status(400).json({ error: "instruction is required." });
    }
    if (!process.env.GEMINI_API_KEY) {
      return res.status(400).json({
        error: "The design agent needs GEMINI_API_KEY in .env (the rest of the app works without it).",
      });
    }

    // Optional grounding: let the design borrow real names from the codebase.
    let grounding = "";
    if (ground && repoPath) {
      try {
        const digest = chatRepository({ inputPath: repoPath, branch, question: instruction });
        grounding = digest.context?.slice(0, 4000) || "";
      } catch {
        grounding = "";
      }
    }

    const prompt = buildDesignPrompt({ instruction, document: document || { nodes: [], edges: [] }, grounding });

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            response_mime_type: "application/json",
            temperature: 0.4,
            maxOutputTokens: 8192,
            thinkingConfig: { thinkingBudget: 0 },
          },
        }),
      }
    );
    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({
        error: data?.error?.message || "Gemini API error.",
      });
    }
    const text = data?.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("").trim();
    if (!text) return res.status(502).json({ error: "The design agent returned an empty response." });

    const plan = safeJsonParse(text);
    const result = applyOperations(document || { nodes: [], edges: [] }, plan.operations || []);

    return res.json({
      summary: plan.summary || "Updated the canvas.",
      document: result.document,
      applied: result.applied,
      rejected: result.rejected,
      operations: (plan.operations || []).length,
    });
  } catch (error) {
    console.error("[design]", error);
    return res.status(500).json({ error: error.message || "The design agent failed." });
  }
});

// ----- Harness-launch (Mode C) -------------------------------------------------------
// Start the project's own entry point THROUGH the instrumentation, then stream
// everything it does. Richer than attach (return values, durations, per-request
// grouping) at the cost of restarting the app under us.

function sseStream(res, session, mapEvent = (event) => event) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  const write = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
  for (const event of session.events) write(mapEvent(event));
  const onEvent = (event) => write(mapEvent(event));
  const onStatus = (status) => write({ kind: "status", status });
  session.emitter.on("event", onEvent);
  session.emitter.on("status", onStatus);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);
  return () => {
    clearInterval(heartbeat);
    session.emitter.off("event", onEvent);
    session.emitter.off("status", onStatus);
  };
}

app.post("/api/launch/start", async (req, res) => {
  try {
    const { path: repoPath, branch, entry, args = [], confirm } = req.body || {};
    if (!confirm) {
      return res.status(400).json({
        error: "Set confirm: true — launching starts your app with its real environment and side effects.",
      });
    }
    if (!repoPath || !entry) {
      return res.status(400).json({ error: "path and entry are required." });
    }

    const info = inspectRepository(repoPath);
    const root = info.rootPath;
    const absolute = path.resolve(root, entry);
    if (!absolute.startsWith(root + path.sep) || !fs.existsSync(absolute)) {
      return res.status(400).json({ error: `Entry file not found inside the repository: ${entry}` });
    }
    if (!NODE_RUN_EXTENSIONS.has(path.extname(entry).toLowerCase())) {
      return res.status(400).json({
        error: "Launch mode currently supports JS/TS entry points (Python launch is planned).",
      });
    }

    const session = startLaunchSession({ root, entry, args: Array.isArray(args) ? args : [] });

    // Annotate streaming events with symbol ids: calls are resolved through the
    // index (memoised per file:line), and returns inherit their call's symbol.
    const symbolByLocation = new Map();
    const symbolBySeq = new Map();
    session.mapEvent = (event) => {
      try {
        if (event.kind === "call") {
          const key = `${event.file}:${event.line}:${event.fn}`;
          if (!symbolByLocation.has(key)) {
            const [mapped] = mapTraceEvents({ inputPath: root, branch, events: [event] }).events;
            symbolByLocation.set(key, mapped?.symbolId || null);
          }
          const symbolId = symbolByLocation.get(key);
          if (symbolId) symbolBySeq.set(event.seq, symbolId);
          if (symbolBySeq.size > 10000) symbolBySeq.clear();
          return { ...event, symbolId };
        }
        if (event.kind === "return" || event.kind === "throw") {
          return { ...event, symbolId: symbolBySeq.get(event.of) || null };
        }
      } catch {
        // index unavailable — stream the raw event
      }
      return event;
    };
    return res.json(launchSessionSummary(session));
  } catch (error) {
    return handleCodebaseError(res, error);
  }
});

app.post("/api/launch/stop", (req, res) => {
  return res.json({ stopped: stopLaunchSession(req.body?.sessionId) });
});

app.get("/api/launch/status", (req, res) => {
  const session = getLaunchSession(String(req.query.sessionId || ""));
  if (!session) return res.status(404).json({ error: "No such launch session." });
  return res.json(launchSessionSummary(session));
});

app.get("/api/launch/events", (req, res) => {
  const session = getLaunchSession(String(req.query.sessionId || ""));
  if (!session) return res.status(404).json({ error: "No such launch session." });
  const cleanup = sseStream(res, session, session.mapEvent || ((event) => event));
  req.on("close", cleanup);
});

// ----- Repository chat --------------------------------------------------------
// Two layers. The scanner produces the grounded half: intent, a compact symbol
// digest, candidate flows, and a deterministic fallback answer + diagram. When
// GEMINI_API_KEY is set, the model PLANS the reply: it writes the answer and
// chooses what to diagram (a flow, one function's internals, which envelopes
// to open, or nothing) — but the diagram itself is always built by the scanner
// from real source, so the model cannot invent nodes. Raw source code is never
// sent; only names, signatures, and file:line locations. Without a key the
// deterministic reply ships as-is, fully offline.

async function planChatReplyWithGemini({ question, history, deterministic }) {
  const conversation = (history || [])
    .slice(-8, -1)
    .map((message) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: String(message.content || "").slice(0, 2000) }],
    }));

  const flowLines = (deterministic.flowsForModel || [])
    .map(
      (flow) =>
        `- id: ${flow.id} | ${flow.label} [${flow.kind}] ${flow.file}:${flow.line} | ${flow.nodeCount} function(s)` +
        (flow.databaseCount ? ` | ${flow.databaseCount} db op(s)` : "") +
        (flow.externalCount ? ` | ${flow.externalCount} external call(s)` : "")
    )
    .join("\n");

  const prompt = `You are the chat assistant inside Function Flow, a tool that turns a local
codebase into grounded, foldable flow diagrams. Answer the user's question and
decide what diagram (if any) should accompany the answer.

Return ONLY valid JSON, no markdown, in exactly this shape:
{
  "answer": "plain text, under 180 words, grounded in the digest below",
  "diagram": {
    "kind": "flow" | "focus" | "none",
    "flowIds": ["id-from-the-flow-list"],
    "focusSymbol": "functionName",
    "open": ["functionName"]
  }
}

How to choose the diagram:
- "focus" + focusSymbol: the user asks about ONE function's internals or a
  specific behaviour that starts inside one function ("what happens inside X",
  "how does X work", follow-ups like "go deeper into X").
- "flow" + flowIds (1-3 ids from the flow list): the user asks about an
  end-to-end behaviour, an entrypoint, or a comparison of flows.
- "none": greetings, meta questions, or when no listed flow/function relates
  to the question. Prefer a diagram when one genuinely helps.
- "open": names of folded functions the user specifically cares about, so
  their envelopes render already opened. Use sparingly (0-3 names).
- Only use function names and flow ids that literally appear below. Never invent.

Answer rules: be specific — name functions and file:line locations from the
digest. Refer to the attached diagram when there is one. If the digest cannot
answer, say exactly what is missing. Plain text only.

Repository digest:
${deterministic.context}

Available flows (for "flow" diagrams):
${flowLines || "(none discovered)"}

Deterministic draft you may improve on (keep factual claims consistent):
${deterministic.answer}

User question: ${question}`;

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": process.env.GEMINI_API_KEY,
      },
      body: JSON.stringify({
        contents: [...conversation, { role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          response_mime_type: "application/json",
          temperature: 0.3,
          // Thinking tokens count against the output budget on 2.5 models and
          // can truncate the JSON; this is a routing call, not a hard problem.
          maxOutputTokens: 2048,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
    }
  );
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error?.message || "Gemini API error.");
  }
  const text = data?.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("").trim();
  if (!text) throw new Error("Gemini returned an empty reply.");
  return safeJsonParse(text);
}

app.post("/api/chat", async (req, res) => {
  try {
    const { path: repoPath, branch, messages } = req.body || {};
    const question = [...(messages || [])].reverse().find((message) => message.role === "user")?.content;
    if (!repoPath || !question) {
      return res.status(400).json({ error: "path and at least one user message are required." });
    }

    const deterministic = chatRepository({ inputPath: repoPath, branch, question });

    let content = deterministic.answer;
    let diagrams = deterministic.payload ? [deterministic.payload] : [];
    let intent = deterministic.intent;
    let refined = false;
    let warning = "";

    if (process.env.GEMINI_API_KEY) {
      try {
        let plan = null;
        let lastError = null;
        for (let attempt = 0; attempt < 2 && !plan; attempt += 1) {
          try {
            plan = await planChatReplyWithGemini({ question, history: messages, deterministic });
          } catch (error) {
            lastError = error;
          }
        }
        if (!plan) throw lastError;
        if (plan?.answer) {
          content = String(plan.answer);
          refined = true;
        }
        const requested = plan?.diagram || {};
        if (requested.kind === "none") {
          diagrams = [];
          intent = "answer";
        } else if (requested.kind === "focus" || requested.kind === "flow") {
          const built = executeChatAction({
            inputPath: repoPath,
            branch,
            question,
            action: {
              kind: requested.kind,
              flowIds: requested.flowIds,
              focusSymbol: requested.focusSymbol,
              open: requested.open,
            },
          });
          if (built) {
            diagrams = [built];
            intent = requested.kind;
          }
        }
      } catch (error) {
        console.error("[chat] Gemini planning failed, using deterministic reply:", error.message);
        warning = `AI unavailable (${error.message}) — this is the grounded local answer instead.`;
      }
    }

    return res.json({
      role: "assistant",
      content,
      diagrams,
      intent,
      matches: deterministic.matches,
      refined,
      warning,
    });
  } catch (error) {
    return handleCodebaseError(res, error);
  }
});

app.post("/api/generate-flow", async (req, res) => {
  try {
    const { message, currentNodes, currentEdges } = req.body;

    if (!message || typeof message !== "string") {
      return res.status(400).json({ error: "Message is required." });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "Missing GEMINI_API_KEY in .env" });
    }

    const prompt = buildPrompt({ message, currentNodes, currentEdges });
    logSection("User message", message);
    logSection("Prompt", prompt);

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [{ text: prompt }],
            },
          ],
          generationConfig: {
            response_mime_type: "application/json",
            temperature: 0.2,
          },
        }),
      }
    );

    const data = await response.json();

    if (!response.ok) {
      const apiMessage =
        data?.error?.message || data?.error?.status || "Gemini API error.";

      return res.status(response.status).json({
        error: apiMessage,
        details: data,
      });
    }

    const text =
      data?.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || "")
        .join("") || "";

    logSection("Raw Gemini text", text || "[empty response]");

    const parsed = safeJsonParse(text);
    logSection("Parsed Gemini payload", JSON.stringify(parsed, null, 2));

    const flow = validateFlow(parsed);
    logSection("Normalized flow", JSON.stringify(flow, null, 2));

    return res.json(flow);
  } catch (error) {
    console.error(error);

    return res.status(500).json({
      error: error.message || "Something went wrong.",
    });
  }
});

app.listen(PORT, HOST, () => {
  console.log(`Server running on http://${HOST}:${PORT}`);
});
