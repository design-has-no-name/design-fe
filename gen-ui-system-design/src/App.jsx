import { useCallback, useMemo, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  applyNodeChanges,
  applyEdgeChanges,
  addEdge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "./index.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "";

function NodeIcon({ icon }) {
  const normalized = icon || "api";

  const icons = {
    browser: "▣",
    mobile: "▯",
    cloud: "☁",
    container: "⬢",
    api: "↔",
    database: "◉",
    cache: "▤",
    queue: "≋",
    worker: "⚙",
    bucket: "▱",
    shield: "◈",
    globe: "◎",
    monitor: "▥",
    lock: "⌾",
  };

  return <span className="node-icon">{icons[normalized] || icons.api}</span>;
}

function SystemNode({ data, selected }) {
  return (
    <div
      className={`system-node kind-${data.kind || "service"} ${
        selected ? "selected" : ""
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="system-node-handle system-node-handle-left"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="system-node-handle system-node-handle-right"
      />

      <div className="system-node-header">
        <NodeIcon icon={data.icon} />

        <div>
          <p className="system-node-kicker">{data.kicker || "Component"}</p>
          <h3>{data.label}</h3>
        </div>
      </div>

      <p className="system-node-body">
        {data.description || "Handles a focused part of the system workflow."}
      </p>

      <div className="system-node-zone">{data.zone || "System"}</div>
    </div>
  );
}

const nodeTypes = {
  system: SystemNode,
};

const starterNodes = [
  {
    id: "browser-client",
    type: "system",
    position: { x: 40, y: 180 },
    data: {
      label: "Browser Client",
      kicker: "Client",
      kind: "client",
      icon: "browser",
      zone: "Public Internet",
      description: "Allows users to interact with the application from the web.",
    },
  },
  {
    id: "edge-cdn",
    type: "system",
    position: { x: 280, y: 180 },
    data: {
      label: "CDN / Edge",
      kicker: "Edge Network",
      kind: "edge",
      icon: "globe",
      zone: "Edge Network",
      description: "Caches static assets and routes requests near the user.",
    },
  },
  {
    id: "api-gateway",
    type: "system",
    position: { x: 540, y: 180 },
    data: {
      label: "API Gateway",
      kicker: "Service",
      kind: "service",
      icon: "api",
      zone: "VPC",
      description: "Receives requests and forwards them to backend services.",
    },
  },
  {
    id: "primary-db",
    type: "system",
    position: { x: 800, y: 180 },
    data: {
      label: "Primary Database",
      kicker: "Database",
      kind: "database",
      icon: "database",
      zone: "Data Layer",
      description: "Stores core application data for durable access.",
    },
  },
];

const starterEdges = [
  {
    id: "browser-edge",
    source: "browser-client",
    target: "edge-cdn",
    label: "Request app",
    animated: true,
  },
  {
    id: "edge-api",
    source: "edge-cdn",
    target: "api-gateway",
    label: "Forward API request",
    animated: true,
  },
  {
    id: "api-db",
    source: "api-gateway",
    target: "primary-db",
    label: "Read/write data",
    animated: true,
  },
];

const samplePrompts = [
  "Create a realistic URL shortener system design with CDN, load balancer, API services, Redis, PostgreSQL, queue, analytics worker, and observability.",
  "Create a cloud-native food delivery system design with customer app, vendor app, driver app, API gateway, order service, location service, Redis, PostgreSQL, queue, notification worker, and maps provider.",
  "Modify the current diagram by adding Kubernetes containers, a VPC boundary, rate limiting, logs, metrics, and tracing.",
];

function getClientDefaults(kind) {
  const normalizedKind = String(kind || "service").toLowerCase();

  return (
    {
      client: { kicker: "Client", icon: "browser", zone: "Public Internet" },
      edge: { kicker: "Edge Network", icon: "globe", zone: "Edge Network" },
      gateway: { kicker: "Gateway", icon: "api", zone: "Ingress" },
      service: { kicker: "Service", icon: "api", zone: "Application Tier" },
      container: { kicker: "Container", icon: "container", zone: "Cluster" },
      cloud: { kicker: "Cloud", icon: "cloud", zone: "Cloud Platform" },
      database: { kicker: "Database", icon: "database", zone: "Data Layer" },
      cache: { kicker: "Cache", icon: "cache", zone: "Data Layer" },
      queue: { kicker: "Queue", icon: "queue", zone: "Async Layer" },
      worker: { kicker: "Worker", icon: "worker", zone: "Async Layer" },
      storage: { kicker: "Storage", icon: "bucket", zone: "Storage Layer" },
      external: { kicker: "External", icon: "globe", zone: "Third Party" },
      observability: {
        kicker: "Observability",
        icon: "monitor",
        zone: "Operations",
      },
      security: { kicker: "Security", icon: "shield", zone: "Security" },
    }[normalizedKind] || {
      kicker: "Component",
      icon: "api",
      zone: "System",
    }
  );
}

function normalizeClientNode(node, index) {
  const label = String(node.data?.label || node.label || `Node ${index + 1}`);
  const kind = node.data?.kind || "service";
  const defaults = getClientDefaults(kind);

  return {
    ...node,
    id: String(node.id || `node-${index}`),
    type: "system",
    position: {
      x: Number(node.position?.x ?? index * 260),
      y: Number(node.position?.y ?? 160),
    },
    data: {
      label,
      kicker: node.data?.kicker || defaults.kicker,
      kind,
      icon: node.data?.icon || defaults.icon,
      zone: node.data?.zone || defaults.zone,
      description:
        node.data?.description ||
        "Handles a focused part of the system workflow.",
    },
  };
}

function normalizeClientEdge(edge, index) {
  return {
    ...edge,
    id: String(edge.id || `edge-${index}`),
    source: String(edge.source),
    target: String(edge.target),
    label: edge.label ? String(edge.label) : undefined,
    animated: Boolean(edge.animated ?? true),
  };
}

export default function App() {
  const [nodes, setNodes] = useState(starterNodes);
  const [edges, setEdges] = useState(starterEdges);
  const [messages, setMessages] = useState([
    {
      role: "assistant",
      content:
        "Tell me what system to design. Example: Create a realistic URL shortener system design with CDN, Redis, PostgreSQL, queue, worker, and observability.",
    },
  ]);
  const [input, setInput] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState("");

  const onNodesChange = useCallback((changes) => {
    setNodes((currentNodes) => applyNodeChanges(changes, currentNodes));
  }, []);

  const onEdgesChange = useCallback((changes) => {
    setEdges((currentEdges) => applyEdgeChanges(changes, currentEdges));
  }, []);

  const onConnect = useCallback((connection) => {
    setEdges((currentEdges) => addEdge(connection, currentEdges));
  }, []);

  const nodeColor = useCallback((node) => {
    const kind = node.data?.kind;

    const colors = {
      client: "#f7d7e6",
      edge: "#dbeafe",
      cloud: "#e0f2fe",
      container: "#ede9fe",
      service: "#edf4ff",
      database: "#fef3c7",
      cache: "#dcfce7",
      queue: "#fae8ff",
      worker: "#ffedd5",
      storage: "#f5f5f4",
      external: "#e7e5e4",
      observability: "#ccfbf1",
      security: "#fee2e2",
    };

    return colors[kind] || "#edf4ff";
  }, []);

  const canSubmit = useMemo(() => {
    return input.trim().length > 0 && !isGenerating;
  }, [input, isGenerating]);

  async function sendMessage(customPrompt) {
    const prompt = customPrompt || input.trim();
    if (!prompt || isGenerating) return;

    setInput("");
    setError("");
    setIsGenerating(true);

    setMessages((current) => [
      ...current,
      { role: "user", content: prompt },
      { role: "assistant", content: "Generating diagram..." },
    ]);

    try {
      const response = await fetch(`${API_BASE_URL}/api/generate-flow`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: prompt,
          currentNodes: nodes,
          currentEdges: edges,
        }),
      });

      const rawResponse = await response.text();
      let data = null;

      try {
        data = rawResponse ? JSON.parse(rawResponse) : null;
      } catch {
        data = null;
      }

      if (!response.ok) {
        const message =
          data?.error ||
          (response.status === 502
            ? "The API server is not running on port 4000. Start it with `npm run server` or `npm run dev:full`."
            : rawResponse || "Failed to generate diagram.");

        throw new Error(message);
      }

      if (!data?.nodes || !data?.edges) {
        throw new Error("The API returned an invalid flow payload.");
      }

      const normalizedNodes = data.nodes.map(normalizeClientNode);
      const normalizedEdges = data.edges.map(normalizeClientEdge);

      console.log("[generate-flow] Client received flow", {
        prompt,
        nodeCount: normalizedNodes.length,
        edgeCount: normalizedEdges.length,
        flow: {
          nodes: normalizedNodes,
          edges: normalizedEdges,
        },
      });

      setNodes(normalizedNodes);
      setEdges(normalizedEdges);

      setMessages((current) => {
        const withoutLoading = current.slice(0, -1);

        return [
          ...withoutLoading,
          {
            role: "assistant",
            content: `Done. Generated ${data.nodes.length} nodes and ${data.edges.length} edges.`,
          },
        ];
      });
    } catch (err) {
      setError(err.message);

      setMessages((current) => {
        const withoutLoading = current.slice(0, -1);

        return [
          ...withoutLoading,
          {
            role: "assistant",
            content: `Error: ${err.message}`,
          },
        ];
      });
    } finally {
      setIsGenerating(false);
    }
  }

  function resetCanvas() {
    setNodes(starterNodes);
    setEdges(starterEdges);
    setMessages([
      {
        role: "assistant",
        content:
          "Canvas reset. Ask me to generate or modify a system design diagram.",
      },
    ]);
    setError("");
  }

  return (
    <div className="app-shell">
      <aside className="chat-panel">
        <div className="brand">
          <div>
            <h1>Gen UI System Design</h1>
            <p>Chat → React Flow diagram</p>
          </div>

          <button className="ghost-button" onClick={resetCanvas}>
            Reset
          </button>
        </div>

        <div className="sample-section">
          <p>Try prompts</p>

          <div className="sample-list">
            {samplePrompts.map((prompt) => (
              <button
                key={prompt}
                className="sample-button"
                onClick={() => sendMessage(prompt)}
                disabled={isGenerating}
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>

        <div className="messages">
          {messages.map((message, index) => (
            <div key={index} className={`message ${message.role}`}>
              <span>{message.role}</span>
              <p>{message.content}</p>
            </div>
          ))}
        </div>

        {error && <div className="error-box">{error}</div>}

        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            sendMessage();
          }}
        >
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Ask: Create a realistic payment system design..."
            rows={3}
          />

          <button disabled={!canSubmit}>
            {isGenerating ? "Generating..." : "Send"}
          </button>
        </form>
      </aside>

      <main className="canvas-panel">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          fitView
        >
          <Background />
          <Controls />
          <MiniMap nodeColor={nodeColor} />
        </ReactFlow>
      </main>
    </div>
  );
}
