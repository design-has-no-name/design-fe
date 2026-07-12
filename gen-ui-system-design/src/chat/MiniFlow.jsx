import { useMemo, useState } from "react";
import { ReactFlow, Background } from "@xyflow/react";
import { CanvasContext, readOnlyCanvasValue } from "../flow/CanvasContext.jsx";
import { nodeTypes } from "../flow/nodeTypes.js";
import { flattenDocument, normalizeDocument } from "../flow/model.js";

// A small read-only canvas rendered inside a chat message. Envelopes still
// open on double-click, so an answer's abstraction can be unfolded in place.
export default function MiniFlow({ document: rawDocument, height = 280 }) {
  const normalized = useMemo(() => normalizeDocument(rawDocument), [rawDocument]);
  const [expandedIds, setExpandedIds] = useState(() => normalized.expandedNodeIds || []);

  const expandedSet = useMemo(() => new Set(expandedIds), [expandedIds]);
  const flat = useMemo(
    () => flattenDocument(normalized, expandedSet),
    [normalized, expandedSet]
  );

  const nodes = flat.nodes.map((node) => ({
    ...node,
    draggable: false,
    connectable: false,
  }));

  function onNodeDoubleClick(_, node) {
    const hasSub = node.data?.__hasSub;
    if (!hasSub) return;
    setExpandedIds((current) =>
      current.includes(node.id)
        ? current.filter((id) => id !== node.id)
        : [...current, node.id]
    );
  }

  return (
    <CanvasContext.Provider value={readOnlyCanvasValue(normalized)}>
      <div className="mini-flow" style={{ height }}>
        <ReactFlow
          key={expandedIds.join("|") || "collapsed"}
          defaultNodes={nodes}
          defaultEdges={flat.edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          proOptions={{ hideAttribution: true }}
          nodesConnectable={false}
          elementsSelectable={false}
          zoomOnScroll={false}
          panOnScroll
          zoomOnDoubleClick={false}
          onNodeDoubleClick={onNodeDoubleClick}
          minZoom={0.2}
        >
          <Background gap={24} />
        </ReactFlow>
      </div>
    </CanvasContext.Provider>
  );
}
