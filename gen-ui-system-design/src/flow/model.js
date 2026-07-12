// Pure helpers for flow documents. A document is a tree: any node can carry
// data.subflow = { nodes, edges }, which the canvas expands in place.

export function uid(prefix = "id") {
  return `${prefix}-${crypto.randomUUID()}`;
}

export function emptyDocument() {
  return {
    nodes: [],
    edges: [],
    selectedStateByNodeId: {},
    expandedNodeIds: [],
  };
}

export function getActiveState(node, selectedStateByNodeId) {
  if (!node?.data?.states?.length) return null;
  const stateId = selectedStateByNodeId[node.id];
  return node.data.states.find((state) => state.id === stateId) || node.data.states[0];
}

export function createStateForNode({ node, name, parentStateKey = null }) {
  return {
    id: uid("state"),
    name: name || `State ${node.data.states.length + 1}`,
    parentStateKey,
    args: [{ id: uid("arg"), name: "arg", spec: "", note: "" }],
    returns: [{ id: uid("ret"), name: "result", spec: "", note: "" }],
    extraNote: "",
  };
}

export function getSelectedEntry(selectedState, selectedPart) {
  if (!selectedState || !selectedPart) return null;
  if (selectedPart.type === "arg") {
    return selectedState.args.find((arg) => arg.id === selectedPart.id) || null;
  }
  if (selectedPart.type === "return") {
    return selectedState.returns.find((ret) => ret.id === selectedPart.id) || null;
  }
  return null;
}

export function getDownstreamNodeIds(sourceId, edges) {
  const result = new Set();
  const queue = [sourceId];
  while (queue.length) {
    const current = queue.shift();
    for (const edge of edges) {
      if (edge.source === current && !result.has(edge.target)) {
        result.add(edge.target);
        queue.push(edge.target);
      }
    }
  }
  return [...result];
}

// ----- Flow animation helpers -------------------------------------------------
// A document may carry a top-level `animation` describing the order in which
// nodes light up. When absent we derive an order by walking edges from the
// roots breadth-first, flowing through expanded envelopes.

export function deriveAnimationSequence(doc, expandedSet) {
  const nodes = doc?.nodes || [];
  const edges = doc?.edges || [];
  if (!nodes.length) return [];

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const incoming = new Set(edges.map((edge) => edge.target));
  const roots = nodes.filter((node) => !incoming.has(node.id)).map((node) => node.id);
  const start = roots.length ? roots : [nodes[0].id];

  const order = [];
  const seen = new Set();
  const queue = [...start];

  function push(id) {
    if (seen.has(id)) return;
    seen.add(id);
    order.push(id);
  }

  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    push(id);

    const node = byId.get(id);
    if (node?.data?.subflow?.nodes?.length && (!expandedSet || expandedSet.has(id))) {
      const inner = deriveAnimationSequence(
        { nodes: node.data.subflow.nodes, edges: node.data.subflow.edges || [] },
        expandedSet
      );
      for (const innerId of inner) push(innerId);
    }

    for (const edge of edges) {
      if (edge.source === id && !seen.has(edge.target)) queue.push(edge.target);
    }
  }

  for (const node of nodes) {
    if (!seen.has(node.id)) push(node.id);
  }

  return order;
}

export function getAnimationSequence(doc, expandedSet) {
  const anim = doc?.animation;
  let sequence = [];

  if (Array.isArray(anim)) {
    sequence = anim;
  } else if (Array.isArray(anim?.sequence)) {
    sequence = anim.sequence;
  } else if (Array.isArray(anim?.steps)) {
    sequence = anim.steps.map((step) =>
      typeof step === "string" ? step : step?.node || step?.id
    );
  }

  sequence = sequence.filter(Boolean);
  if (!sequence.length) sequence = deriveAnimationSequence(doc, expandedSet);
  return sequence;
}

export function getAnimationSpeed(doc) {
  const value = doc?.animation?.speedMs;
  return Number.isFinite(value) && value > 120 ? value : 900;
}

export function findAnimEdgeId(edges, prevId, curId) {
  if (!curId) return null;
  if (prevId) {
    const direct = edges.find((edge) => edge.source === prevId && edge.target === curId);
    if (direct) return direct.id;
  }
  const incoming = edges.find((edge) => edge.target === curId);
  return incoming ? incoming.id : null;
}

// ----- Nested subflow helpers -------------------------------------------------

export const CHILD_W = 300;
export const CHILD_H = 170;
export const GROUP_HEADER = 58;

export function isExpanded(node, expandedSet) {
  return expandedSet.has(node.id) && (node.data?.subflow?.nodes?.length || 0) > 0;
}

export function flattenDocument(doc, expandedSet) {
  const flatNodes = [];
  const flatEdges = [...(doc.edges || [])];

  function walk(nodes, parentId) {
    for (const node of nodes) {
      const expanded = isExpanded(node, expandedSet);
      const hasSub = (node.data?.subflow?.nodes?.length || 0) > 0;

      const rendered = {
        id: node.id,
        type: node.type || "functionNode",
        position: node.position || { x: 0, y: 0 },
        data: { ...node.data, __expanded: expanded, __hasSub: hasSub },
      };

      if (parentId) {
        rendered.parentId = parentId;
        rendered.extent = "parent";
      }

      if (expanded) {
        const children = node.data.subflow.nodes;
        let maxX = 0;
        let maxY = 0;
        for (const child of children) {
          maxX = Math.max(maxX, (child.position?.x || 0) + CHILD_W);
          maxY = Math.max(maxY, (child.position?.y || 0) + CHILD_H);
        }
        rendered.style = {
          width: Math.max(420, maxX + 40),
          height: Math.max(GROUP_HEADER + 140, maxY + 40),
        };
      }

      flatNodes.push(rendered);

      if (expanded) {
        flatEdges.push(...(node.data.subflow.edges || []));
        walk(node.data.subflow.nodes, node.id);
      }
    }
  }

  walk(doc.nodes || [], null);
  return { nodes: flatNodes, edges: flatEdges };
}

export function buildParentMap(nodes, parentId, map) {
  for (const node of nodes) {
    map[node.id] = parentId;
    if (node.data?.subflow?.nodes) {
      buildParentMap(node.data.subflow.nodes, node.id, map);
    }
  }
  return map;
}

export function patchNodeInTree(nodes, id, patch) {
  return nodes.map((node) => {
    if (node.id === id) return { ...node, ...patch };
    const sub = node.data?.subflow;
    if (sub?.nodes) {
      return {
        ...node,
        data: {
          ...node.data,
          subflow: { ...sub, nodes: patchNodeInTree(sub.nodes, id, patch) },
        },
      };
    }
    return node;
  });
}

export function removeNodeFromTree(nodes, id) {
  return nodes
    .filter((node) => node.id !== id)
    .map((node) => {
      const sub = node.data?.subflow;
      if (sub?.nodes) {
        return {
          ...node,
          data: {
            ...node.data,
            subflow: {
              nodes: removeNodeFromTree(sub.nodes, id),
              edges: (sub.edges || []).filter(
                (edge) => edge.source !== id && edge.target !== id
              ),
            },
          },
        };
      }
      return node;
    });
}

export function removeEdgeFromTree(edges, nodes, edgeId) {
  return {
    edges: (edges || []).filter((edge) => edge.id !== edgeId),
    nodes: (nodes || []).map((node) => {
      const sub = node.data?.subflow;
      if (sub?.nodes || sub?.edges) {
        const result = removeEdgeFromTree(sub.edges, sub.nodes, edgeId);
        return {
          ...node,
          data: { ...node.data, subflow: { nodes: result.nodes, edges: result.edges } },
        };
      }
      return node;
    }),
  };
}

export function patchEdgeInTree(edges, nodes, edgeId, patch) {
  return {
    edges: (edges || []).map((edge) => (edge.id === edgeId ? { ...edge, ...patch } : edge)),
    nodes: (nodes || []).map((node) => {
      const sub = node.data?.subflow;
      if (!sub?.nodes && !sub?.edges) return node;
      const result = patchEdgeInTree(sub.edges, sub.nodes, edgeId, patch);
      return {
        ...node,
        data: { ...node.data, subflow: { nodes: result.nodes, edges: result.edges } },
      };
    }),
  };
}

export function addEdgeToScope(doc, parentId, edge) {
  if (!parentId) {
    return { ...doc, edges: [...(doc.edges || []), edge] };
  }
  return {
    ...doc,
    nodes: patchSubflowEdges(doc.nodes, parentId, edge),
  };
}

function patchSubflowEdges(nodes, parentId, edge) {
  return nodes.map((node) => {
    if (node.id === parentId) {
      const sub = node.data?.subflow || { nodes: [], edges: [] };
      return {
        ...node,
        data: { ...node.data, subflow: { ...sub, edges: [...(sub.edges || []), edge] } },
      };
    }
    const sub = node.data?.subflow;
    if (sub?.nodes) {
      return {
        ...node,
        data: { ...node.data, subflow: { ...sub, nodes: patchSubflowEdges(sub.nodes, parentId, edge) } },
      };
    }
    return node;
  });
}

export function findNodeInTree(nodes, id) {
  for (const node of nodes) {
    if (node.id === id) return node;
    const sub = node.data?.subflow;
    if (sub?.nodes) {
      const found = findNodeInTree(sub.nodes, id);
      if (found) return found;
    }
  }
  return null;
}

// Every node id in the tree that carries a subflow (used by expand/collapse all).
export function collectEnvelopeIds(nodes, out = []) {
  for (const node of nodes || []) {
    if (node.data?.subflow?.nodes?.length) out.push(node.id);
    if (node.data?.subflow?.nodes) collectEnvelopeIds(node.data.subflow.nodes, out);
  }
  return out;
}

export function normalizeDocument(raw) {
  const doc = raw?.document || raw || {};
  const normalizeNodes = (nodes) =>
    (nodes || []).map((node, index) => {
      const type = node.type || "functionNode";
      const data = { ...(node.data || {}) };

      if (type === "functionNode" && !(data.states?.length > 0)) {
        data.states = [
          {
            id: uid("state"),
            name: "State 1",
            parentStateKey: null,
            args: [],
            returns: [],
            extraNote: "",
          },
        ];
      }

      if (data.subflow?.nodes) {
        data.subflow = {
          nodes: normalizeNodes(data.subflow.nodes),
          edges: data.subflow.edges || [],
        };
      }

      return {
        id: node.id || uid("fn"),
        type,
        position: node.position || { x: 120 + index * 60, y: 120 + index * 40 },
        data,
      };
    });

  return {
    nodes: normalizeNodes(doc.nodes),
    edges: doc.edges || [],
    selectedStateByNodeId: doc.selectedStateByNodeId || {},
    expandedNodeIds: doc.expandedNodeIds || [],
    animation: doc.animation || undefined,
    scan: doc.scan || undefined,
    flows: doc.flows || [],
  };
}

export function offsetSubflowNodes(nodes) {
  if (!nodes?.length) return nodes || [];
  const minX = Math.min(...nodes.map((n) => n.position?.x ?? 0));
  const minY = Math.min(...nodes.map((n) => n.position?.y ?? 0));
  return nodes.map((node) => ({
    ...node,
    position: {
      x: (node.position?.x ?? 0) - minX + 30,
      y: (node.position?.y ?? 0) - minY + GROUP_HEADER + 16,
    },
  }));
}

export const NODE_TYPE_OPTIONS = [
  { type: "functionNode", label: "Function" },
  { type: "databaseNode", label: "Database" },
  { type: "externalNode", label: "External / API" },
  { type: "variableNode", label: "Variable / Value" },
  { type: "objectNode", label: "Object instance" },
  { type: "moduleNode", label: "Module / Group" },
];

export function makeNodeData(type, index) {
  switch (type) {
    case "databaseNode":
      return { label: `table_${index + 1}`, engine: "PostgreSQL", description: "" };
    case "externalNode":
      return { label: `service_${index + 1}`, service: "External API", description: "" };
    case "variableNode":
      return { name: `value${index + 1}`, value: "", valueType: "string" };
    case "objectNode":
      return { name: `instance${index + 1}`, className: "Object", fields: [] };
    case "moduleNode":
      return { label: `module_${index + 1}`, description: "", subflow: { nodes: [], edges: [] } };
    default:
      return {
        variableName: `var${index + 1}`,
        functionName: `function${index + 1}`,
        states: [
          {
            id: uid("state"),
            name: "State 1",
            parentStateKey: null,
            args: [],
            returns: [],
            extraNote: "",
          },
        ],
      };
  }
}

// Every edge in the document tree: root edges, each subflow's edges, and an
// implicit containment edge from a container to each node in its subflow — a
// folded child's parent is its container even when no wire is drawn.
export function collectAllEdges(nodes, rootEdges) {
  const edges = [...(rootEdges || [])];
  const walk = (list) => {
    for (const node of list || []) {
      const sub = node.data?.subflow;
      if (!sub?.nodes?.length) continue;
      edges.push(...(sub.edges || []));
      for (const child of sub.nodes) {
        edges.push({
          id: `containment-${node.id}-${child.id}`,
          source: node.id,
          target: child.id,
          __containment: true,
        });
      }
      walk(sub.nodes);
    }
  };
  walk(nodes || []);
  return edges;
}

// Switching a node's state flips every downstream state linked to it via
// parentStateKey — traversing subflow scopes and containment, breadth-first,
// so a flipped child can flip its own linked children in turn.
export function cascadeStateSelection(doc, nodeId, stateId) {
  const allEdges = collectAllEdges(doc.nodes, doc.edges);
  const downstreamIds = getDownstreamNodeIds(nodeId, allEdges);
  const nextSelection = { ...(doc.selectedStateByNodeId || {}), [nodeId]: stateId };

  for (const childId of downstreamIds) {
    const childNode = findNodeInTree(doc.nodes || [], childId);
    if (!childNode?.data?.states?.length) continue;
    for (const edge of allEdges) {
      if (edge.target !== childId) continue;
      const parentStateId = nextSelection[edge.source];
      if (!parentStateId) continue;
      const linkedState = childNode.data.states.find(
        (state) => state.parentStateKey === `${edge.source}:${parentStateId}`
      );
      if (linkedState) {
        nextSelection[childId] = linkedState.id;
        break;
      }
    }
  }

  return nextSelection;
}

// Stamp a state linked to the node's current state onto every descendant —
// through envelopes — so the whole branch can follow the parent's variants.
// Returns the updated document, or null when the node has no states.
export function ensureChildStates(doc, parentNodeId) {
  const parentNode = findNodeInTree(doc.nodes || [], parentNodeId);
  const parentStateId =
    (doc.selectedStateByNodeId || {})[parentNodeId] || parentNode?.data?.states?.[0]?.id;
  if (!parentStateId) return null;

  const parentStateKey = `${parentNodeId}:${parentStateId}`;
  const allEdges = collectAllEdges(doc.nodes, doc.edges);
  const childIds = getDownstreamNodeIds(parentNodeId, allEdges);

  let nextNodes = doc.nodes || [];
  for (const childId of childIds) {
    const node = findNodeInTree(nextNodes, childId);
    if (!node?.data?.states?.length) continue;
    if (node.data.states.some((state) => state.parentStateKey === parentStateKey)) continue;
    const newState = createStateForNode({ node, name: `For ${parentStateKey}`, parentStateKey });
    nextNodes = patchNodeInTree(nextNodes, childId, {
      data: { ...node.data, states: [...node.data.states, newState] },
    });
  }

  return { ...doc, nodes: nextNodes };
}

// How many functions the document holds vs. how many are folded out of sight.
export function getDocFunctionStats(nodes) {
  let total = 0;
  const walk = (list, depth) => {
    for (const node of list || []) {
      if (node.type === "functionNode") total += 1;
      walk(node.data?.subflow?.nodes, depth + 1);
    }
  };
  walk(nodes, 0);
  const atRoot = (nodes || []).filter((node) => node.type === "functionNode").length;
  return { total, folded: total - atRoot };
}

export function nodeDisplayName(node) {
  if (!node) return "";
  if (node.type === "functionNode") {
    return `${node.data.variableName} = ${node.data.functionName}()`;
  }
  return node.data.label || node.data.name || node.id;
}
