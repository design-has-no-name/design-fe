import express from "express";
import cors from "cors";
import dotenv from "dotenv";

dotenv.config();

const app = express();

app.use(cors());
app.use(express.json({ limit: "1mb" }));

const PORT = Number(process.env.PORT || 4000);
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

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});