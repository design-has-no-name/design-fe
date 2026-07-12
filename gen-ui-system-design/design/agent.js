// The design agent: turn a natural-language instruction into a canvas document,
// or edit the document already on the canvas.
//
// Unlike the chat (which explains *existing* code and is strictly grounded in
// the index), the design agent is generative: it invents architecture. It still
// speaks the canvas's own format (FLOW_JSON_SPEC.md), so anything it produces is
// editable with the normal tools — nodes can be dragged, states added, envelopes
// expanded, and inner flows attached.
//
// The model returns a list of OPERATIONS rather than a whole document, so it can
// modify a large diagram without re-emitting (and corrupting) every node.

const NODE_TYPES = new Set([
  "functionNode",
  "databaseNode",
  "externalNode",
  "variableNode",
  "objectNode",
  "moduleNode",
]);

let idCounter = 0;
function newId(prefix) {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

// A compact view of the current canvas: enough for the model to reference and
// modify existing nodes without shipping every note and state.
export function summarizeDocument(document, depth = 0, out = []) {
  for (const node of document?.nodes || []) {
    out.push({
      id: node.id,
      type: node.type,
      label:
        node.type === "functionNode"
          ? `${node.data?.variableName || "result"} = ${node.data?.functionName || "fn"}()`
          : node.data?.label || node.data?.name || node.id,
      depth,
      hasSubflow: Boolean(node.data?.subflow?.nodes?.length),
    });
    if (node.data?.subflow?.nodes?.length) {
      summarizeDocument({ nodes: node.data.subflow.nodes }, depth + 1, out);
    }
  }
  return out;
}

export function documentContext(document) {
  const nodes = summarizeDocument(document);
  if (!nodes.length) return "The canvas is empty.";
  const lines = nodes.map(
    (node) => `${"  ".repeat(node.depth)}- ${node.id} [${node.type}] ${node.label}${node.hasSubflow ? " (has inner flow)" : ""}`
  );
  const edges = (document.edges || []).map(
    (edge) => `- ${edge.id}: ${edge.source} -> ${edge.target} "${edge.label || ""}"`
  );
  return [
    "Nodes on the canvas:",
    ...lines,
    edges.length ? "\nEdges:" : "",
    ...edges,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 6000);
}

export function buildDesignPrompt({ instruction, document, grounding }) {
  return `You are the design agent inside Function Flow, a canvas for system and code
flow diagrams. The user is DESIGNING — inventing or reshaping architecture — not
just viewing existing code. Turn their instruction into concrete edits.

Return ONLY valid JSON (no markdown, no commentary) of the form:
{
  "summary": "one sentence describing what you changed",
  "operations": [ ... ]
}

Operation types:
{ "op": "addNode", "id": "optional-stable-id", "nodeType": "functionNode|databaseNode|externalNode|variableNode|objectNode|moduleNode",
  "parentId": "optional id of a node to nest this INSIDE (its inner flow)",
  "label": "for non-function nodes: the title",
  "variableName": "for functionNode: left side of the assignment",
  "functionName": "for functionNode: the function called",
  "args": [{ "name": "cartId", "spec": "string" }],
  "returns": [{ "name": "order", "spec": "Order" }],
  "service": "for externalNode: the provider (Stripe, Twilio...)",
  "engine": "for databaseNode: PostgreSQL, Redis...",
  "description": "short, concrete",
  "note": "optional longer note" }

{ "op": "addEdge", "source": "node-id", "target": "node-id", "label": "what crosses this wire" }
{ "op": "updateNode", "id": "existing-node-id", "label": "...", "variableName": "...", "functionName": "...", "description": "...", "note": "..." }
{ "op": "removeNode", "id": "existing-node-id" }
{ "op": "removeEdge", "id": "existing-edge-id" }
{ "op": "clear" }   // wipe the canvas first — ONLY when the user asks for something entirely new

Rules:
- Reference existing nodes by the ids listed below. Invent new ids only for new
  nodes (short, kebab-case, meaningful: "svc-payments", "db-orders").
- MODIFY what is there when the user asks to change, extend, or refactor. Use
  "clear" only when they clearly want to start over ("design a new X from scratch").
- Prefer specific names over generic ones: "chargeCard", not "process".
- Give every edge a real label ("publish order.created", "UPDATE status=paid"),
  never "data" or "HTTP".
- Use parentId to express hierarchy: put the steps that happen INSIDE a function
  in that function's inner flow rather than flattening everything.
- Model datastores as databaseNode, third-party services as externalNode, and
  values/config as variableNode.
- Keep the diagram readable: 4-12 top-level nodes, detail nested inside them.
${grounding ? `\nThe user's real codebase (use these names where they fit):\n${grounding}\n` : ""}
Current canvas:
${documentContext(document)}

User instruction: ${instruction}`;
}

// Apply model operations to a document. Everything is validated: unknown node
// types, dangling edges and unknown ids are dropped rather than trusted, so a
// bad model response can never corrupt the canvas.
export function applyOperations(document, operations) {
  const applied = [];
  const rejected = [];

  let doc = {
    nodes: [...(document?.nodes || [])],
    edges: [...(document?.edges || [])],
    selectedStateByNodeId: { ...(document?.selectedStateByNodeId || {}) },
    expandedNodeIds: [...(document?.expandedNodeIds || [])],
    ...(document?.scan ? { scan: document.scan } : {}),
    ...(document?.flows ? { flows: document.flows } : {}),
  };

  const findNode = (nodes, id) => {
    for (const node of nodes || []) {
      if (node.id === id) return node;
      const found = findNode(node.data?.subflow?.nodes, id);
      if (found) return found;
    }
    return null;
  };
  const allIds = (nodes, out = new Set()) => {
    for (const node of nodes || []) {
      out.add(node.id);
      allIds(node.data?.subflow?.nodes, out);
    }
    return out;
  };
  const patchTree = (nodes, id, patch) =>
    (nodes || []).map((node) => {
      if (node.id === id) return { ...node, ...patch };
      if (node.data?.subflow?.nodes) {
        return {
          ...node,
          data: {
            ...node.data,
            subflow: { ...node.data.subflow, nodes: patchTree(node.data.subflow.nodes, id, patch) },
          },
        };
      }
      return node;
    });
  const removeTree = (nodes, id) =>
    (nodes || [])
      .filter((node) => node.id !== id)
      .map((node) =>
        node.data?.subflow?.nodes
          ? {
              ...node,
              data: {
                ...node.data,
                subflow: {
                  nodes: removeTree(node.data.subflow.nodes, id),
                  edges: (node.data.subflow.edges || []).filter(
                    (edge) => edge.source !== id && edge.target !== id
                  ),
                },
              },
            }
          : node
      );

  function makeNode(operation, index) {
    const type = NODE_TYPES.has(operation.nodeType) ? operation.nodeType : "functionNode";
    const id = operation.id && !allIds(doc.nodes).has(operation.id) ? operation.id : newId(type.slice(0, 2));
    const position = {
      x: 80 + (index % 4) * 360,
      y: 120 + Math.floor(index / 4) * 240,
    };

    let data;
    if (type === "functionNode") {
      data = {
        variableName: operation.variableName || "result",
        functionName: operation.functionName || operation.label || "newFunction",
        states: [
          {
            id: newId("state"),
            name: "Design",
            parentStateKey: null,
            args: (operation.args || []).slice(0, 8).map((arg) => ({
              id: newId("arg"),
              name: String(arg?.name || "arg"),
              spec: String(arg?.spec || ""),
              note: "",
            })),
            returns: (operation.returns || []).slice(0, 8).map((ret) => ({
              id: newId("ret"),
              name: String(ret?.name || "result"),
              spec: String(ret?.spec || ""),
              note: "",
            })),
            extraNote: operation.note || operation.description || "",
          },
        ],
      };
    } else if (type === "databaseNode") {
      data = {
        label: operation.label || "table",
        engine: operation.engine || "PostgreSQL",
        description: operation.description || "",
        note: operation.note || "",
      };
    } else if (type === "externalNode") {
      data = {
        label: operation.label || "endpoint",
        service: operation.service || "External",
        description: operation.description || "",
        note: operation.note || "",
      };
    } else if (type === "variableNode") {
      data = {
        name: operation.label || "value",
        valueType: operation.spec || operation.description || "string",
        value: operation.value ?? "",
        note: operation.note || "",
      };
    } else if (type === "objectNode") {
      data = {
        name: operation.label || "instance",
        className: operation.className || operation.label || "Object",
        fields: Array.isArray(operation.fields) ? operation.fields.slice(0, 10) : [],
        note: operation.note || "",
      };
    } else {
      data = {
        label: operation.label || "module",
        description: operation.description || "",
        note: operation.note || "",
        subflow: { nodes: [], edges: [] },
      };
    }

    return { id, type, position, data };
  }

  let added = 0;
  for (const operation of operations || []) {
    const op = operation?.op;

    if (op === "clear") {
      doc = { ...doc, nodes: [], edges: [], selectedStateByNodeId: {}, expandedNodeIds: [] };
      applied.push("cleared the canvas");
      continue;
    }

    if (op === "addNode") {
      const node = makeNode(operation, added);
      added += 1;
      if (operation.parentId) {
        const parent = findNode(doc.nodes, operation.parentId);
        if (!parent) {
          rejected.push(`addNode: unknown parentId ${operation.parentId}`);
          continue;
        }
        const sub = parent.data?.subflow || { nodes: [], edges: [] };
        const innerIndex = sub.nodes.length;
        node.position = { x: 30 + (innerIndex % 3) * 340, y: 74 + Math.floor(innerIndex / 3) * 230 };
        doc.nodes = patchTree(doc.nodes, parent.id, {
          data: { ...parent.data, subflow: { ...sub, nodes: [...sub.nodes, node] } },
        });
        if (!doc.expandedNodeIds.includes(parent.id)) doc.expandedNodeIds.push(parent.id);
      } else {
        doc.nodes = [...doc.nodes, node];
      }
      if (node.type === "functionNode") {
        doc.selectedStateByNodeId[node.id] = node.data.states[0].id;
      }
      applied.push(`added ${node.id}`);
      continue;
    }

    if (op === "addEdge") {
      const ids = allIds(doc.nodes);
      if (!ids.has(operation.source) || !ids.has(operation.target)) {
        rejected.push(`addEdge: unknown endpoint (${operation.source} -> ${operation.target})`);
        continue;
      }
      if (operation.source === operation.target) {
        rejected.push("addEdge: self-loop");
        continue;
      }
      // Place the edge in the scope both endpoints share (their subflow, or root).
      const scopeOf = (id) => {
        const walk = (nodes, parentId) => {
          for (const node of nodes || []) {
            if (node.id === id) return parentId;
            const inner = walk(node.data?.subflow?.nodes, node.id);
            if (inner !== undefined) return inner;
          }
          return undefined;
        };
        return walk(doc.nodes, null);
      };
      const edge = {
        id: newId("edge"),
        source: operation.source,
        target: operation.target,
        type: "step",
        animated: true,
        label: operation.label || "",
      };
      const sourceScope = scopeOf(operation.source);
      const targetScope = scopeOf(operation.target);
      if (sourceScope && sourceScope === targetScope) {
        const parent = findNode(doc.nodes, sourceScope);
        const sub = parent.data.subflow;
        doc.nodes = patchTree(doc.nodes, sourceScope, {
          data: { ...parent.data, subflow: { ...sub, edges: [...(sub.edges || []), edge] } },
        });
      } else {
        doc.edges = [...doc.edges, edge];
      }
      applied.push(`connected ${operation.source} -> ${operation.target}`);
      continue;
    }

    if (op === "updateNode") {
      const node = findNode(doc.nodes, operation.id);
      if (!node) {
        rejected.push(`updateNode: unknown id ${operation.id}`);
        continue;
      }
      const data = { ...node.data };
      if (node.type === "functionNode") {
        if (operation.variableName) data.variableName = operation.variableName;
        if (operation.functionName) data.functionName = operation.functionName;
        if (operation.note || operation.description) {
          const states = [...(data.states || [])];
          if (states[0]) {
            states[0] = { ...states[0], extraNote: operation.note || operation.description };
            data.states = states;
          }
        }
      } else {
        if (operation.label) data.label = operation.label;
        if (operation.description !== undefined) data.description = operation.description;
        if (operation.note !== undefined) data.note = operation.note;
        if (operation.service) data.service = operation.service;
        if (operation.engine) data.engine = operation.engine;
      }
      doc.nodes = patchTree(doc.nodes, operation.id, { data });
      applied.push(`updated ${operation.id}`);
      continue;
    }

    if (op === "removeNode") {
      if (!allIds(doc.nodes).has(operation.id)) {
        rejected.push(`removeNode: unknown id ${operation.id}`);
        continue;
      }
      doc.nodes = removeTree(doc.nodes, operation.id);
      doc.edges = doc.edges.filter(
        (edge) => edge.source !== operation.id && edge.target !== operation.id
      );
      delete doc.selectedStateByNodeId[operation.id];
      doc.expandedNodeIds = doc.expandedNodeIds.filter((id) => id !== operation.id);
      applied.push(`removed ${operation.id}`);
      continue;
    }

    if (op === "removeEdge") {
      const before = doc.edges.length;
      doc.edges = doc.edges.filter((edge) => edge.id !== operation.id);
      if (doc.edges.length === before) rejected.push(`removeEdge: unknown id ${operation.id}`);
      else applied.push(`removed edge ${operation.id}`);
      continue;
    }

    rejected.push(`unknown operation: ${JSON.stringify(op)}`);
  }

  // Drop any edge that lost an endpoint along the way.
  const finalIds = allIds(doc.nodes);
  doc.edges = doc.edges.filter((edge) => finalIds.has(edge.source) && finalIds.has(edge.target));

  return { document: doc, applied, rejected };
}
