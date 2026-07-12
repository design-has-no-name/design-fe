import { Handle, Position } from "@xyflow/react";
import { useCanvas } from "./CanvasContext.jsx";
import { getActiveState } from "./model.js";

// Extra CSS state classes shared by every node type: flow-animation highlight
// (active / already-fired / dimmed) and the "connected to the selected wire"
// highlight.
function flowStateClasses(data) {
  return [
    data.__animActive ? "anim-active" : "",
    data.__animVisited ? "anim-visited" : "",
    data.__animDim ? "anim-dim" : "",
    data.__wireHighlight ? "wire-highlight" : "",
    data.__liveActive ? "live-active" : "",
    data.__liveHits ? "live-hit" : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// Badge showing how many times a live-attached process has executed this node.
function LiveBadge({ data }) {
  if (!data.__liveHits) return null;
  return <span className="live-badge" title="Hits captured from the live process">◉ {data.__liveHits}</span>;
}

export function FunctionNode({ id, data, selected }) {
  const {
    document: activeDocument,
    setDocument: setActiveDocument,
    connectMode,
    connectSourceId,
    readOnly,
  } = useCanvas();

  const selectedStateByNodeId = activeDocument.selectedStateByNodeId || {};
  const activeState =
    getActiveState({ id, data }, selectedStateByNodeId) || {
      name: "",
      args: [],
      returns: [],
    };
  const highlightedVar = activeDocument.highlightedVar;

  const isHighlighted =
    highlightedVar &&
    [data.variableName, ...activeState.args.map((a) => a.name), ...activeState.returns.map((r) => r.name)].includes(
      highlightedVar
    );
  const isConnectSource = connectMode && connectSourceId === id;
  const isConnectTarget = connectMode && connectSourceId && connectSourceId !== id;

  function updateNodeData(patch) {
    setActiveDocument((doc) => ({
      ...doc,
      nodes: doc.nodes.map((node) =>
        node.id === id ? { ...node, data: { ...node.data, ...patch } } : node
      ),
    }));
  }

  function selectVariable(varName, part) {
    setActiveDocument((doc) => ({
      ...doc,
      selectedNodeId: id,
      selectedPart: part,
      highlightedVar: varName,
    }));
  }

  if (data.__expanded) {
    return (
      <div
        className={`fn-node is-group ${selected ? "selected" : ""} ${
          isConnectSource ? "connect-source" : ""
        } ${isConnectTarget ? "connect-target" : ""} ${flowStateClasses(data)}`}
      >
        <Handle type="target" position={Position.Left} />
        <div className="group-head">
          <span className="group-title">
            {data.variableName} = {data.functionName}()
          </span>
          <span className="group-hint">inner flow · double-click to collapse</span>
        </div>
        <Handle type="source" position={Position.Right} />
      </div>
    );
  }

  return (
    <div
      className={`fn-node ${selected ? "selected" : ""} ${
        isHighlighted ? "highlighted" : ""
      } ${isConnectSource ? "connect-source" : ""} ${
        isConnectTarget ? "connect-target" : ""
      } ${flowStateClasses(data)}`}
    >
      <Handle type="target" position={Position.Left} />

      {data.__hasSub && <span className="sub-badge" title="Has inner flow — double-click">⊕ inner</span>}
      <LiveBadge data={data} />

      <div
        className="fn-node-top nodrag nopan"
        onClick={() =>
          setActiveDocument((doc) => ({
            ...doc,
            selectedNodeId: id,
            selectedPart: { type: "extra" },
          }))
        }
      >
        <input
          className="nodrag nopan"
          value={data.variableName}
          readOnly={readOnly}
          onChange={(e) => updateNodeData({ variableName: e.target.value })}
          onClick={(e) => {
            e.stopPropagation();
            selectVariable(data.variableName, { type: "var" });
          }}
          onPointerDown={(e) => e.stopPropagation()}
          placeholder="var"
        />

        <span>=</span>

        <input
          className="nodrag nopan"
          value={data.functionName}
          readOnly={readOnly}
          onChange={(e) => updateNodeData({ functionName: e.target.value })}
          onClick={(e) => {
            e.stopPropagation();
            setActiveDocument((doc) => ({
              ...doc,
              selectedNodeId: id,
              selectedPart: { type: "function" },
            }));
          }}
          onPointerDown={(e) => e.stopPropagation()}
          placeholder="functionName"
        />

        <span>()</span>
      </div>

      <div className="fn-node-body">
        <div className="port-list">
          <p>Args</p>

          {activeState.args.map((arg) => (
            <button
              key={arg.id}
              className={`nodrag nopan ${highlightedVar === arg.name ? "active-var" : ""}`}
              onClick={(event) => {
                event.stopPropagation();
                selectVariable(arg.name, { type: "arg", id: arg.id });
              }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {arg.name || "arg"}
            </button>
          ))}
        </div>

        <div className="port-list right">
          <p>Returns</p>

          {activeState.returns.map((ret) => (
            <button
              key={ret.id}
              className={`nodrag nopan ${highlightedVar === ret.name ? "active-var" : ""}`}
              onClick={(event) => {
                event.stopPropagation();
                selectVariable(ret.name, { type: "return", id: ret.id });
              }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {ret.name || "return"}
            </button>
          ))}
        </div>
      </div>

      <div className="fn-state-pill">
        {data.abstract?.functions
          ? `${activeState?.name || ""} · ${data.abstract.functions} folded`
          : activeState?.name || "No state"}
      </div>

      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function useConnectChrome(id) {
  const { connectMode, connectSourceId } = useCanvas();
  return {
    isConnectSource: connectMode && connectSourceId === id,
    isConnectTarget: connectMode && connectSourceId && connectSourceId !== id,
  };
}

// Shared chrome for the non-function node types.
function NodeFrame({ id, kind, selected, data, kicker, title, children }) {
  const { isConnectSource, isConnectTarget } = useConnectChrome(id);

  const classes = `flow-node node-${kind} ${selected ? "selected" : ""} ${
    isConnectSource ? "connect-source" : ""
  } ${isConnectTarget ? "connect-target" : ""} ${flowStateClasses(data)}`;

  if (data.__expanded) {
    return (
      <div className={`${classes} is-group`}>
        <Handle type="target" position={Position.Left} />
        <div className="group-head">
          <span className="group-title">{title}</span>
          <span className="group-hint">inner flow · double-click to collapse</span>
        </div>
        <Handle type="source" position={Position.Right} />
      </div>
    );
  }

  return (
    <div className={classes}>
      <Handle type="target" position={Position.Left} />
      {data.__hasSub && (
        <span className="sub-badge" title="Has inner flow — double-click">
          ⊕ inner
        </span>
      )}
      <div className="flow-node-head">
        <span className="flow-kicker">{kicker}</span>
      </div>
      <div className="flow-node-title">{title}</div>
      {children}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

export function DatabaseNode({ id, data, selected }) {
  return (
    <NodeFrame
      id={id}
      kind="database"
      selected={selected}
      data={data}
      kicker="Database"
      title={data.label || data.table || "table"}
    >
      {data.engine && <div className="flow-node-sub">{data.engine}</div>}
      {data.description && <p className="flow-node-desc">{data.description}</p>}
    </NodeFrame>
  );
}

export function ExternalNode({ id, data, selected }) {
  return (
    <NodeFrame
      id={id}
      kind="external"
      selected={selected}
      data={data}
      kicker={data.service || "External"}
      title={data.label || "service"}
    >
      {data.description && <p className="flow-node-desc">{data.description}</p>}
    </NodeFrame>
  );
}

export function VariableNode({ id, data, selected }) {
  const hasValue = data.value !== undefined && data.value !== "";
  return (
    <NodeFrame
      id={id}
      kind="variable"
      selected={selected}
      data={data}
      kicker={data.valueType || "value"}
      title={data.name || "value"}
    >
      {hasValue && <code className="flow-node-value">{String(data.value)}</code>}
    </NodeFrame>
  );
}

export function ObjectNode({ id, data, selected }) {
  return (
    <NodeFrame
      id={id}
      kind="object"
      selected={selected}
      data={data}
      kicker={data.className || "object"}
      title={data.name || "instance"}
    >
      {Array.isArray(data.fields) && data.fields.length > 0 && (
        <ul className="flow-node-fields">
          {data.fields.map((field, index) => (
            <li key={index}>
              <span>{field.key}</span>
              <code>{String(field.value)}</code>
            </li>
          ))}
        </ul>
      )}
    </NodeFrame>
  );
}

// An abstraction envelope: a group of related functions folded into one node
// (e.g. the scanner's "shared helpers"). Double-click opens the inner flow.
export function ModuleNode({ id, data, selected }) {
  return (
    <NodeFrame
      id={id}
      kind="module"
      selected={selected}
      data={data}
      kicker="Module"
      title={data.label || "module"}
    >
      {data.description && <p className="flow-node-desc">{data.description}</p>}
    </NodeFrame>
  );
}

