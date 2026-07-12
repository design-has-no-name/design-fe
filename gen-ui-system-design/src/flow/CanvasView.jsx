import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReactFlow, Background, Controls, MiniMap } from "@xyflow/react";
import { CanvasContext } from "./CanvasContext.jsx";
import { nodeTypes } from "./nodeTypes.js";
import { api } from "../lib/api.js";
import {
  uid,
  GROUP_HEADER,
  NODE_TYPE_OPTIONS,
  addEdgeToScope,
  buildParentMap,
  cascadeStateSelection,
  collectAllEdges,
  collectEnvelopeIds,
  createStateForNode,
  ensureChildStates,
  findAnimEdgeId,
  findNodeInTree,
  flattenDocument,
  getActiveState,
  getAnimationSequence,
  getAnimationSpeed,
  getSelectedEntry,
  getDocFunctionStats,
  makeNodeData,
  nodeDisplayName,
  normalizeDocument,
  offsetSubflowNodes,
  patchEdgeInTree,
  patchNodeInTree,
  removeEdgeFromTree,
  removeNodeFromTree,
} from "./model.js";

// The full editable canvas: left panel (scan / build / play), the React Flow
// surface, and the right inspector. It owns no persistence — the parent hands
// in a document and receives every change through onDocumentChange.
export default function CanvasView({
  document: activeDocument,
  onDocumentChange,
  defaultScanPath = "",
  onRepoDetected,
  exportName = "Function Flow",
}) {
  const setActiveDocument = onDocumentChange;

  const [connectMode, setConnectMode] = useState(false);
  const [connectSourceId, setConnectSourceId] = useState("");
  const [selectedEdgeId, setSelectedEdgeId] = useState("");
  const rfRef = useRef(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteAttachTo, setPasteAttachTo] = useState("");
  const [scanOpen, setScanOpen] = useState(false);
  const [scanPath, setScanPath] = useState(defaultScanPath);
  const [scanQuery, setScanQuery] = useState("");
  const [scanBranch, setScanBranch] = useState("");
  const [scanInfo, setScanInfo] = useState(null);
  const [scanCatalog, setScanCatalog] = useState(null);
  const [selectedScanFlows, setSelectedScanFlows] = useState([]);
  const [scanError, setScanError] = useState("");
  const [scanBusy, setScanBusy] = useState("");
  const [newNodeType, setNewNodeType] = useState("functionNode");

  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);

  // Run-with-tracing state: per-node args drafts and the last captured run.
  const [runArgsByNode, setRunArgsByNode] = useState({});
  const [runBusy, setRunBusy] = useState(false);
  const [lastRun, setLastRun] = useState(null);

  // Live attach (Mode B): a recording session against a running --inspect process.
  const [inspectUrl, setInspectUrl] = useState(
    () => localStorage.getItem("function-flow:inspect-url") || "http://127.0.0.1:9229"
  );
  const [attach, setAttach] = useState(null); // { sessionId, status, probed, ... }
  const [attachError, setAttachError] = useState("");
  const [liveHits, setLiveHits] = useState([]); // newest first
  const [liveCounts, setLiveCounts] = useState({}); // symbolId -> hit count
  const liveSourceRef = useRef(null);

  const [animIndex, setAnimIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const animTimer = useRef(null);

  const treeNodes = useMemo(() => activeDocument.nodes || [], [activeDocument.nodes]);
  const expandedSet = useMemo(
    () => new Set(activeDocument.expandedNodeIds || []),
    [activeDocument.expandedNodeIds]
  );

  const flat = useMemo(
    () => flattenDocument(activeDocument, expandedSet),
    [activeDocument, expandedSet]
  );
  const parentMap = useMemo(() => buildParentMap(treeNodes, null, {}), [treeNodes]);
  const envelopeIds = useMemo(() => collectEnvelopeIds(treeNodes), [treeNodes]);
  const docStats = useMemo(() => getDocFunctionStats(treeNodes), [treeNodes]);

  // React Flow (controlled mode) reports measured node sizes back through
  // onNodesChange; cache them or the nodes stay invisible.
  const [measuredById, setMeasuredById] = useState({});

  const animSequence = useMemo(
    () => getAnimationSequence(activeDocument, expandedSet),
    [activeDocument, expandedSet]
  );
  const animMode = animIndex >= 0;
  const animActiveId = animMode ? animSequence[animIndex] : null;
  const animPrevId = animMode && animIndex > 0 ? animSequence[animIndex - 1] : null;
  const animVisited = useMemo(
    () => new Set(animSequence.slice(0, animIndex + 1)),
    [animSequence, animIndex]
  );
  const animEdgeId = animMode ? findAnimEdgeId(flat.edges, animPrevId, animActiveId) : null;

  const selectedEdge = flat.edges.find((edge) => edge.id === selectedEdgeId);
  const wireHighlightIds = useMemo(
    () => new Set(selectedEdge ? [selectedEdge.source, selectedEdge.target] : []),
    [selectedEdge]
  );

  // The node hit most recently by the live process pulses; every node that has
  // been hit at all wears its hit count.
  const latestLiveId = liveHits[0]?.symbolId || null;

  const nodes = flat.nodes.map((node) => {
    const data = {
      ...node.data,
      __animActive: node.id === animActiveId,
      __animVisited: animMode && animVisited.has(node.id) && node.id !== animActiveId,
      __animDim: animMode && !animVisited.has(node.id),
      __wireHighlight: wireHighlightIds.has(node.id),
      __liveHits: liveCounts[node.id] || 0,
      __liveActive: node.id === latestLiveId,
    };
    const rendered = { ...node, data };
    if (measuredById[node.id]) rendered.measured = measuredById[node.id];
    return rendered;
  });

  const edges = flat.edges.map((edge) => {
    const isSelected = edge.id === selectedEdgeId;
    const isAnimEdge = edge.id === animEdgeId;
    return {
      ...edge,
      selected: isSelected,
      animated: edge.animated || isSelected || isAnimEdge,
      zIndex: isSelected ? 1000 : isAnimEdge ? 900 : edge.zIndex,
      className: [edge.className, isSelected ? "edge-bright" : "", isAnimEdge ? "edge-anim" : ""]
        .filter(Boolean)
        .join(" "),
    };
  });

  const functionTargets = useMemo(() => {
    const out = [];
    const walk = (list) => {
      for (const node of list) {
        if (node.type === "functionNode") {
          out.push({ id: node.id, label: `${node.data.variableName} = ${node.data.functionName}()` });
        }
        if (node.data?.subflow?.nodes) walk(node.data.subflow.nodes);
      }
    };
    walk(treeNodes);
    return out;
  }, [treeNodes]);

  const selectedStateByNodeId = activeDocument.selectedStateByNodeId || {};
  const selectedNode = findNodeInTree(treeNodes, activeDocument.selectedNodeId);
  const selectedState =
    selectedNode?.type === "functionNode"
      ? getActiveState(selectedNode, selectedStateByNodeId)
      : null;
  const selectedPart = activeDocument.selectedPart;
  const selectedEntry = getSelectedEntry(selectedState, selectedPart);

  const fitSignature = nodes.map((node) => node.id).join("|");
  const visibleNodeCount = nodes.length;
  useEffect(() => {
    if (!rfRef.current || visibleNodeCount === 0) return;
    const timer = setTimeout(() => {
      rfRef.current?.fitView({ padding: 0.2, duration: 250 });
    }, 60);
    return () => clearTimeout(timer);
  }, [fitSignature, visibleNodeCount]);

  const onNodesChange = useCallback(
    (changes) => {
      const dimensionChanges = changes.filter(
        (change) => change.type === "dimensions" && change.dimensions
      );
      if (dimensionChanges.length) {
        setMeasuredById((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const change of dimensionChanges) {
            const current = prev[change.id];
            if (
              !current ||
              current.width !== change.dimensions.width ||
              current.height !== change.dimensions.height
            ) {
              next[change.id] = change.dimensions;
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }

      const structuralChanges = changes.filter(
        (change) =>
          (change.type === "position" && change.position) || change.type === "remove"
      );
      if (!structuralChanges.length) return;

      setActiveDocument((doc) => {
        let nextNodes = doc.nodes || [];
        for (const change of structuralChanges) {
          if (change.type === "position" && change.position) {
            nextNodes = patchNodeInTree(nextNodes, change.id, { position: change.position });
          } else if (change.type === "remove") {
            nextNodes = removeNodeFromTree(nextNodes, change.id);
          }
        }
        return { ...doc, nodes: nextNodes };
      });
    },
    [setActiveDocument]
  );

  const onEdgesChange = useCallback(
    (changes) => {
      const removedSelectedEdge = changes.some(
        (change) => change.type === "remove" && change.id === selectedEdgeId
      );

      setActiveDocument((doc) => {
        let next = { edges: doc.edges || [], nodes: doc.nodes || [] };
        for (const change of changes) {
          if (change.type === "remove") {
            next = removeEdgeFromTree(next.edges, next.nodes, change.id);
          }
        }
        return { ...doc, edges: next.edges, nodes: next.nodes };
      });

      if (removedSelectedEdge) setSelectedEdgeId("");
    },
    [selectedEdgeId, setActiveDocument]
  );

  const connectNodes = useCallback(
    (sourceId, targetId) => {
      const edgeId = `${sourceId}-${targetId}-${Date.now()}`;
      const edge = {
        id: edgeId,
        source: sourceId,
        target: targetId,
        type: "step",
        animated: true,
        label: "passes value/function",
      };
      const sourceParent = parentMap[sourceId] || null;
      const targetParent = parentMap[targetId] || null;
      const scope = sourceParent && sourceParent === targetParent ? sourceParent : null;
      setActiveDocument((doc) => addEdgeToScope(doc, scope, edge));
      return edgeId;
    },
    [parentMap, setActiveDocument]
  );

  const onConnect = useCallback(
    (connection) => {
      if (!connection.source || !connection.target || connection.source === connection.target) {
        return;
      }
      const edgeId = connectNodes(connection.source, connection.target);
      setConnectSourceId("");
      setSelectedEdgeId(edgeId);
    },
    [connectNodes]
  );

  const onNodeDoubleClick = useCallback(
    (_, node) => {
      const treeNode = findNodeInTree(activeDocument.nodes || [], node.id);
      if (!treeNode?.data?.subflow?.nodes?.length) return;

      setActiveDocument((doc) => {
        const current = new Set(doc.expandedNodeIds || []);
        if (current.has(node.id)) current.delete(node.id);
        else current.add(node.id);
        return { ...doc, expandedNodeIds: [...current] };
      });
    },
    [activeDocument.nodes, setActiveDocument]
  );

  // ----- Abstraction level controls ----------------------------------------

  function collapseAll() {
    setActiveDocument((doc) => ({ ...doc, expandedNodeIds: [] }));
  }
  function expandTopLevel() {
    setActiveDocument((doc) => ({
      ...doc,
      expandedNodeIds: (doc.nodes || [])
        .filter((node) => node.data?.subflow?.nodes?.length)
        .map((node) => node.id),
    }));
  }
  function expandAll() {
    setActiveDocument((doc) => ({ ...doc, expandedNodeIds: collectEnvelopeIds(doc.nodes || []) }));
  }

  function addNode() {
    const nodeId = newNodeType === "functionNode" ? uid("fn") : uid("node");
    const rootCount = treeNodes.length;
    const data = makeNodeData(newNodeType, rootCount);
    const stateId = data.states?.[0]?.id;

    const newNode = {
      id: nodeId,
      type: newNodeType,
      position: { x: 180 + rootCount * 40, y: 140 + rootCount * 40 },
      data,
    };

    setActiveDocument((doc) => ({
      ...doc,
      nodes: [...(doc.nodes || []), newNode],
      selectedNodeId: nodeId,
      selectedStateByNodeId: stateId
        ? { ...(doc.selectedStateByNodeId || {}), [nodeId]: stateId }
        : doc.selectedStateByNodeId || {},
    }));
  }

  function loadIncomingDocument(parsed, attachTo = "") {
    const incoming = normalizeDocument(parsed);

    if (attachTo) {
      setActiveDocument((doc) => {
        const nextNodes = patchNodeInTree(doc.nodes || [], attachTo, {
          data: {
            ...(findNodeInTree(doc.nodes || [], attachTo)?.data || {}),
            subflow: {
              nodes: offsetSubflowNodes(incoming.nodes),
              edges: incoming.edges,
            },
          },
        });
        const expanded = new Set(doc.expandedNodeIds || []);
        expanded.add(attachTo);
        return {
          ...doc,
          nodes: nextNodes,
          expandedNodeIds: [...expanded],
          selectedStateByNodeId: {
            ...(doc.selectedStateByNodeId || {}),
            ...incoming.selectedStateByNodeId,
          },
        };
      });
    } else {
      setActiveDocument(() => ({ ...incoming, selectedNodeId: "", selectedPart: null }));
    }
  }

  function applyPaste() {
    let parsed;
    try {
      parsed = JSON.parse(pasteText);
    } catch (error) {
      alert(`Invalid JSON: ${error.message}`);
      return;
    }
    loadIncomingDocument(parsed, pasteAttachTo);
    setPasteOpen(false);
    setPasteText("");
    setPasteAttachTo("");
  }

  function exportJson() {
    const payload = { name: exportName, document: activeDocument };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = window.document.createElement("a");
    anchor.href = url;
    anchor.download = `${exportName}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function inspectCodebase() {
    if (!scanPath.trim()) {
      setScanError("Enter a local project folder path first.");
      return;
    }
    setScanBusy("inspect");
    setScanError("");
    try {
      const info = await api.inspect(scanPath);
      setScanInfo(info);
      const branch = info.currentBranch || "";
      setScanBranch(branch);
      onRepoDetected?.(info);
      const catalog = await api.discover({ path: info.rootPath, branch, query: scanQuery });
      setScanCatalog(catalog);
      setSelectedScanFlows([]);
    } catch (error) {
      setScanInfo(null);
      setScanCatalog(null);
      setScanError(error.message);
    } finally {
      setScanBusy("");
    }
  }

  async function discoverCodebase() {
    if (!scanPath.trim()) {
      setScanError("Enter a local project folder path first.");
      return;
    }
    setScanBusy("discover");
    setScanError("");
    try {
      const catalog = await api.discover({ path: scanPath, branch: scanBranch, query: scanQuery });
      setScanCatalog(catalog);
      setSelectedScanFlows([]);
    } catch (error) {
      setScanError(error.message);
    } finally {
      setScanBusy("");
    }
  }

  function toggleScanFlow(flowId) {
    setSelectedScanFlows((current) =>
      current.includes(flowId) ? current.filter((id) => id !== flowId) : [...current, flowId]
    );
  }

  async function scanCodebase() {
    if (!scanPath.trim()) {
      setScanError("Enter a local project folder path first.");
      return;
    }
    setScanBusy("scan");
    setScanError("");
    try {
      const payload = await api.scan({
        path: scanPath,
        branch: scanBranch,
        query: scanQuery,
        flowIds: selectedScanFlows,
      });
      loadIncomingDocument(payload);
      setScanOpen(false);
    } catch (error) {
      setScanError(error.message);
    } finally {
      setScanBusy("");
    }
  }

  function handleNodeClick(_, node) {
    if (!connectMode) {
      setActiveDocument((doc) => ({
        ...doc,
        selectedNodeId: node.id,
        selectedPart: { type: "extra" },
      }));
      return;
    }

    if (!connectSourceId) {
      setConnectSourceId(node.id);
      return;
    }

    if (connectSourceId === node.id) {
      setConnectSourceId("");
      return;
    }

    connectNodes(connectSourceId, node.id);
    setConnectSourceId("");
  }

  function handleEdgeClick(event, edge) {
    event.stopPropagation();
    setSelectedEdgeId(edge.id);
    setActiveDocument((doc) => ({ ...doc, selectedNodeId: "", selectedPart: null }));
  }

  function handlePaneClick() {
    setSelectedEdgeId("");
    setConnectSourceId("");
  }

  // ----- Panels / viewport / wires / animation (also exposed as flowTools) ---

  const collapseLeftPanel = useCallback((value = true) => setLeftCollapsed(value), []);
  const collapseRightPanel = useCallback((value = true) => setRightCollapsed(value), []);
  const toggleLeftPanel = useCallback(() => setLeftCollapsed((v) => !v), []);
  const toggleRightPanel = useCallback(() => setRightCollapsed((v) => !v), []);
  const enterFullscreen = useCallback(() => {
    setLeftCollapsed(true);
    setRightCollapsed(true);
  }, []);
  const exitFullscreen = useCallback(() => {
    setLeftCollapsed(false);
    setRightCollapsed(false);
  }, []);

  const fitView = useCallback(() => {
    rfRef.current?.fitView({ padding: 0.2, duration: 300 });
  }, []);
  const focusNode = useCallback((nodeId, zoom = 1.1) => {
    const node = rfRef.current?.getNode?.(nodeId);
    if (!node) return;
    const x = (node.positionAbsolute?.x ?? node.position?.x ?? 0) + (node.width || 150) / 2;
    const y = (node.positionAbsolute?.y ?? node.position?.y ?? 0) + (node.height || 60) / 2;
    rfRef.current?.setCenter(x, y, { zoom, duration: 450 });
  }, []);

  const selectWire = useCallback(
    (edgeId) => {
      setSelectedEdgeId(edgeId || "");
      setActiveDocument((doc) => ({ ...doc, selectedNodeId: "", selectedPart: null }));
    },
    [setActiveDocument]
  );
  const clearWireSelection = useCallback(() => setSelectedEdgeId(""), []);
  const listWires = useCallback(
    () => flat.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, label: edge.label })),
    [flat.edges]
  );

  const stopAnimation = useCallback(() => {
    if (animTimer.current) clearInterval(animTimer.current);
    animTimer.current = null;
    setIsPlaying(false);
    setAnimIndex(-1);
  }, []);
  const pauseAnimation = useCallback(() => setIsPlaying(false), []);
  const goToAnimationStep = useCallback(
    (index) => {
      if (!animSequence.length) return;
      const clamped = Math.max(0, Math.min(index, animSequence.length - 1));
      setIsPlaying(false);
      setAnimIndex(clamped);
    },
    [animSequence.length]
  );
  const stepAnimation = useCallback(
    (delta = 1) => {
      if (!animSequence.length) return;
      setIsPlaying(false);
      setAnimIndex((current) => {
        const base = current < 0 ? 0 : current;
        return Math.max(0, Math.min(base + delta, animSequence.length - 1));
      });
    },
    [animSequence.length]
  );
  const playAnimation = useCallback(() => {
    if (!animSequence.length) return;
    setAnimIndex((current) => (current < 0 || current >= animSequence.length - 1 ? 0 : current));
    setIsPlaying(true);
  }, [animSequence.length]);

  useEffect(() => {
    if (!isPlaying) return undefined;
    if (!animSequence.length) return undefined;
    const speed = getAnimationSpeed(activeDocument);
    animTimer.current = setInterval(() => {
      setAnimIndex((current) => {
        if (current + 1 >= animSequence.length) {
          if (animTimer.current) clearInterval(animTimer.current);
          animTimer.current = null;
          setIsPlaying(false);
          return current;
        }
        return current + 1;
      });
    }, speed);
    return () => {
      if (animTimer.current) clearInterval(animTimer.current);
      animTimer.current = null;
    };
  }, [isPlaying, animSequence, activeDocument]);

  useEffect(() => {
    if (animIndex < 0 || !animActiveId) return;
    const currentZoom = rfRef.current?.getZoom?.() ?? 0.85;
    focusNode(animActiveId, Math.min(currentZoom, 1));
  }, [animActiveId, animIndex, focusNode]);

  useEffect(() => {
    window.flowTools = {
      toggleLeftPanel,
      toggleRightPanel,
      collapseLeftPanel,
      collapseRightPanel,
      enterFullscreen,
      exitFullscreen,
      fitView,
      focusNode,
      selectWire,
      clearWireSelection,
      listWires,
      playAnimation,
      pauseAnimation,
      stopAnimation,
      stepAnimation,
      goToAnimationStep,
      getAnimationSequence: () => [...animSequence],
      getAnimationState: () => ({
        index: animIndex,
        total: animSequence.length,
        playing: isPlaying,
        activeNodeId: animActiveId,
      }),
    };
    return () => {
      if (window.flowTools) delete window.flowTools;
    };
  });

  function addArg() {
    if (!selectedNode || !selectedState) return;
    const nextArg = { id: uid("arg"), name: `arg${selectedState.args.length + 1}`, spec: "", note: "" };
    updateActiveState(selectedNode.id, { args: [...selectedState.args, nextArg] });
    setActiveDocument((doc) => ({
      ...doc,
      selectedNodeId: selectedNode.id,
      selectedPart: { type: "arg", id: nextArg.id },
      highlightedVar: nextArg.name,
    }));
  }

  function addReturn() {
    if (!selectedNode || !selectedState) return;
    const nextReturn = { id: uid("ret"), name: `return${selectedState.returns.length + 1}`, spec: "", note: "" };
    updateActiveState(selectedNode.id, { returns: [...selectedState.returns, nextReturn] });
    setActiveDocument((doc) => ({
      ...doc,
      selectedNodeId: selectedNode.id,
      selectedPart: { type: "return", id: nextReturn.id },
      highlightedVar: nextReturn.name,
    }));
  }

  function updateActiveState(nodeId, patch) {
    setActiveDocument((doc) => {
      const node = findNodeInTree(doc.nodes || [], nodeId);
      if (!node?.data?.states?.length) return doc;

      const stateId = doc.selectedStateByNodeId?.[nodeId] || node.data.states[0].id;
      const states = node.data.states.map((state) =>
        state.id === stateId ? { ...state, ...patch } : state
      );

      return {
        ...doc,
        nodes: patchNodeInTree(doc.nodes || [], nodeId, { data: { ...node.data, states } }),
      };
    });
  }

  function updateSelectedNote(value) {
    if (!selectedNode || !selectedState || !selectedPart) return;

    if (["extra", "var", "function"].includes(selectedPart.type)) {
      updateActiveState(selectedNode.id, { extraNote: value });
      return;
    }

    if (selectedPart.type === "arg") {
      updateActiveState(selectedNode.id, {
        args: selectedState.args.map((arg) =>
          arg.id === selectedPart.id ? { ...arg, note: value } : arg
        ),
      });
      return;
    }

    if (selectedPart.type === "return") {
      updateActiveState(selectedNode.id, {
        returns: selectedState.returns.map((ret) =>
          ret.id === selectedPart.id ? { ...ret, note: value } : ret
        ),
      });
    }
  }

  function getSelectedNote() {
    if (!selectedState || !selectedPart) return "";
    if (["extra", "var", "function"].includes(selectedPart.type)) {
      return selectedState.extraNote || "";
    }
    if (selectedPart.type === "arg") {
      return selectedState.args.find((arg) => arg.id === selectedPart.id)?.note || "";
    }
    if (selectedPart.type === "return") {
      return selectedState.returns.find((ret) => ret.id === selectedPart.id)?.note || "";
    }
    return "";
  }

  function updateSelectedEntryField(field, value) {
    if (!selectedNode || !selectedState || !selectedPart) return;

    if (selectedPart.type === "arg") {
      updateActiveState(selectedNode.id, {
        args: selectedState.args.map((arg) =>
          arg.id === selectedPart.id ? { ...arg, [field]: value } : arg
        ),
      });
      if (field === "name") {
        setActiveDocument((doc) => ({ ...doc, highlightedVar: value }));
      }
      return;
    }

    if (selectedPart.type === "return") {
      updateActiveState(selectedNode.id, {
        returns: selectedState.returns.map((ret) =>
          ret.id === selectedPart.id ? { ...ret, [field]: value } : ret
        ),
      });
      if (field === "name") {
        setActiveDocument((doc) => ({ ...doc, highlightedVar: value }));
      }
    }
  }

  function updateSelectedNodeField(field, value) {
    if (!selectedNode) return;
    const nodeId = selectedNode.id;

    setActiveDocument((doc) => {
      const node = findNodeInTree(doc.nodes || [], nodeId);
      if (!node) return doc;
      return {
        ...doc,
        nodes: patchNodeInTree(doc.nodes || [], nodeId, {
          data: { ...node.data, [field]: value },
        }),
        highlightedVar: field === "variableName" ? value : doc.highlightedVar,
      };
    });
  }

  function toggleInnerFlow() {
    if (!selectedNode) return;
    const nodeId = selectedNode.id;
    const hasSub = (selectedNode.data?.subflow?.nodes?.length || 0) > 0;

    setActiveDocument((doc) => {
      const node = findNodeInTree(doc.nodes || [], nodeId);
      if (!node) return doc;

      const expanded = new Set(doc.expandedNodeIds || []);
      let nextData;

      if (hasSub) {
        nextData = { ...node.data };
        delete nextData.subflow;
        expanded.delete(nodeId);
      } else {
        nextData = {
          ...node.data,
          subflow: {
            nodes: [
              {
                id: uid("fn"),
                type: "functionNode",
                position: { x: 40, y: GROUP_HEADER + 24 },
                data: makeNodeData("functionNode", 0),
              },
            ],
            edges: [],
          },
        };
        expanded.add(nodeId);
      }

      return {
        ...doc,
        nodes: patchNodeInTree(doc.nodes || [], nodeId, { data: nextData }),
        expandedNodeIds: [...expanded],
      };
    });
  }

  function deleteSelectedEdge() {
    if (!selectedEdgeId) return;
    setActiveDocument((doc) => {
      const result = removeEdgeFromTree(doc.edges, doc.nodes, selectedEdgeId);
      return { ...doc, edges: result.edges, nodes: result.nodes };
    });
    setSelectedEdgeId("");
    setConnectSourceId("");
  }

  function updateSelectedEdgeLabel(value) {
    if (!selectedEdgeId) return;
    setActiveDocument((doc) => {
      const result = patchEdgeInTree(doc.edges, doc.nodes, selectedEdgeId, { label: value });
      return { ...doc, edges: result.edges, nodes: result.nodes };
    });
  }

  function deleteSelectedNode() {
    if (!selectedNode) return;
    const nodeId = selectedNode.id;

    setActiveDocument((doc) => {
      const nextStateSelection = { ...(doc.selectedStateByNodeId || {}) };
      delete nextStateSelection[nodeId];
      const expanded = (doc.expandedNodeIds || []).filter((id) => id !== nodeId);

      return {
        ...doc,
        nodes: removeNodeFromTree(doc.nodes || [], nodeId),
        edges: (doc.edges || []).filter(
          (edge) => edge.source !== nodeId && edge.target !== nodeId
        ),
        selectedNodeId: "",
        selectedPart: null,
        selectedStateByNodeId: nextStateSelection,
        expandedNodeIds: expanded,
        highlightedVar:
          doc.highlightedVar === selectedNode.data?.variableName ? "" : doc.highlightedVar,
      };
    });

    setSelectedEdgeId("");
    setConnectSourceId("");
  }

  function createNodeState(nodeId) {
    const node = findNodeInTree(treeNodes, nodeId);
    if (!node) return;

    // Consider wires in every scope plus containment, so a folded node links
    // its new state to its container's current state.
    const allEdges = collectAllEdges(treeNodes, activeDocument.edges);
    const firstParentEdge = allEdges.find((edge) => edge.target === nodeId);
    let parentStateKey = null;

    if (firstParentEdge) {
      const parentStateId = selectedStateByNodeId[firstParentEdge.source];
      if (parentStateId) {
        parentStateKey = `${firstParentEdge.source}:${parentStateId}`;
      }
    }

    const name = prompt("State name?");
    if (!name) return;

    const newState = createStateForNode({ node, name, parentStateKey });

    setActiveDocument((doc) => ({
      ...doc,
      nodes: patchNodeInTree(doc.nodes || [], nodeId, {
        data: { ...node.data, states: [...node.data.states, newState] },
      }),
      selectedStateByNodeId: {
        ...(doc.selectedStateByNodeId || {}),
        [nodeId]: newState.id,
      },
    }));
  }

  // Stamp a linked state onto every descendant of the selected parent state —
  // through envelopes — so switching the parent cascades down the whole branch.
  function ensureChildStateForParent(parentNodeId) {
    setActiveDocument((doc) => ensureChildStates(doc, parentNodeId) || doc);
  }

  // Scope-aware cascade: flips linked states across subflow scopes, treating
  // a container as the parent of its folded inner nodes.
  function selectNodeState(nodeId, stateId) {
    setActiveDocument((doc) => ({
      ...doc,
      selectedStateByNodeId: cascadeStateSelection(doc, nodeId, stateId),
    }));
  }

  // ----- Run with tracing -----------------------------------------------------

  function argSkeleton(spec = "", name = "") {
    const hint = `${spec} ${name}`.toLowerCase();
    if (/\[\]|array|list/.test(hint)) return [];
    if (/number|int|float|amount|count|qty|price/.test(hint)) return 0;
    if (/bool/.test(hint)) return false;
    if (/\{|object|dict|record|cart|order|input|request|payload|options|props|config|body|event|message/.test(hint)) return {};
    return "";
  }

  function runArgsDraftFor(node, state) {
    if (runArgsByNode[node.id] !== undefined) return runArgsByNode[node.id];
    const skeleton = (state?.args || []).map((arg) => argSkeleton(arg.spec, arg.name));
    return JSON.stringify(skeleton, null, 2);
  }

  function formatValue(value) {
    try {
      const text = JSON.stringify(value, null, 1);
      return text?.length > 900 ? `${text.slice(0, 900)}…` : text ?? "";
    } catch {
      return String(value);
    }
  }

  // Lay a captured trace onto the document: one new state per traced node with
  // the real args/return values, and the executed order as the animation.
  function applyRunOverlay(run) {
    const resultsBySeq = new Map();
    for (const event of run.events || []) {
      if (event.kind === "return" || event.kind === "throw") resultsBySeq.set(event.of, event);
    }
    const callsBySymbol = new Map();
    const order = [];
    for (const event of run.events || []) {
      if (event.kind !== "call" || !event.symbolId) continue;
      if (!callsBySymbol.has(event.symbolId)) {
        callsBySymbol.set(event.symbolId, { args: event.args, seq: event.seq, count: 0 });
        order.push(event.symbolId);
      }
      callsBySymbol.get(event.symbolId).count += 1;
    }
    if (!order.length) return false;

    const label = `run ${new Date().toLocaleTimeString()}`;
    setActiveDocument((doc) => {
      let nodes = doc.nodes || [];
      const selection = { ...(doc.selectedStateByNodeId || {}) };
      for (const [symbolId, info] of callsBySymbol) {
        const node = findNodeInTree(nodes, symbolId);
        if (!node?.data?.states?.length) continue;
        const outcome = resultsBySeq.get(info.seq);
        const base = node.data.states[0];
        const argValues = info.args || {};
        const newState = {
          id: uid("state"),
          name: label,
          parentStateKey: null,
          args: (base.args || []).map((arg, index) => ({
            ...arg,
            id: uid("arg"),
            note:
              arg.name in argValues
                ? formatValue(argValues[arg.name])
                : formatValue(Object.values(argValues)[index]),
          })),
          returns: (base.returns?.length ? base.returns : [{ name: "result", spec: "" }]).map(
            (ret, index) => ({
              ...ret,
              id: uid("ret"),
              note:
                index === 0
                  ? outcome?.kind === "throw"
                    ? `THREW ${formatValue(outcome.error)}`
                    : formatValue(outcome?.result)
                  : "",
            })
          ),
          extraNote: [
            `Captured by ${label}`,
            `called ×${info.count}`,
            outcome?.durationMs != null ? `${outcome.durationMs}ms` : "",
            outcome?.kind === "throw" ? "threw an exception" : "",
          ]
            .filter(Boolean)
            .join(" · "),
        };
        nodes = patchNodeInTree(nodes, symbolId, {
          data: { ...node.data, states: [...node.data.states, newState] },
        });
        selection[symbolId] = newState.id;
      }
      return {
        ...doc,
        nodes,
        selectedStateByNodeId: selection,
        animation: { speedMs: 700, sequence: order },
      };
    });
    return true;
  }

  // ----- Live attach -----------------------------------------------------------

  const canvasSymbolIds = useMemo(() => {
    const ids = [];
    const walk = (list) => {
      for (const node of list || []) {
        if (node.type === "functionNode" && node.data?.source?.file) ids.push(node.id);
        walk(node.data?.subflow?.nodes);
      }
    };
    walk(treeNodes);
    return ids;
  }, [treeNodes]);

  const stopLiveStream = useCallback(() => {
    liveSourceRef.current?.close();
    liveSourceRef.current = null;
  }, []);

  async function startAttach() {
    const repoPath = activeDocument.scan?.rootPath || defaultScanPath;
    if (!repoPath) {
      setAttachError("Scan the codebase first so the repository root is known.");
      return;
    }
    if (!canvasSymbolIds.length) {
      setAttachError("Load a flow first — the functions on this canvas are what gets probed.");
      return;
    }
    setAttachError("");
    try {
      const session = await api.attachStart({
        path: repoPath,
        branch: activeDocument.scan?.branch,
        inspectUrl,
        symbolIds: canvasSymbolIds,
      });
      localStorage.setItem("function-flow:inspect-url", inspectUrl);
      setAttach(session);
      setLiveHits([]);
      setLiveCounts({});

      const source = new EventSource(api.attachEventsUrl(session.sessionId));
      liveSourceRef.current = source;
      source.onmessage = (message) => {
        const event = JSON.parse(message.data);
        if (event.kind === "status") {
          setAttach((current) => (current ? { ...current, status: event.status } : current));
          if (event.status === "closed") stopLiveStream();
          return;
        }
        if (event.kind !== "call") return;
        setLiveHits((current) => [event, ...current].slice(0, 200));
        setLiveCounts((current) => ({
          ...current,
          [event.symbolId]: (current[event.symbolId] || 0) + 1,
        }));
      };
      source.onerror = () => {
        setAttachError("Live event stream dropped. Stop and re-attach if the app is still running.");
      };
    } catch (error) {
      setAttachError(error.message);
    }
  }

  async function stopAttach() {
    stopLiveStream();
    if (attach?.sessionId) {
      try {
        await api.attachStop(attach.sessionId);
      } catch {
        // the session may already be gone
      }
    }
    setAttach(null);
  }

  // On unmount (tab switch, navigation) stop the server-side session too —
  // otherwise its probes keep briefly pausing the target app with no UI attached.
  const attachIdRef = useRef(null);
  useEffect(() => {
    attachIdRef.current = attach?.sessionId || null;
  }, [attach]);
  useEffect(
    () => () => {
      stopLiveStream();
      if (attachIdRef.current) void api.attachStop(attachIdRef.current);
    },
    [stopLiveStream]
  );

  // Write the captured live hits onto the canvas as states, exactly like a run.
  function applyLiveCapture() {
    const events = [...liveHits].reverse(); // chronological
    const applied = applyRunOverlay({ events });
    if (!applied) {
      setAttachError("No captured hits mapped onto nodes on this canvas.");
      return;
    }
    setLastRun({
      fn: "live capture",
      ok: true,
      applied: true,
      events,
      at: new Date().toLocaleTimeString(),
    });
  }

  async function runSelectedFunction() {
    if (!selectedNode?.data?.source?.file || runBusy) return;
    const repoPath = activeDocument.scan?.rootPath || defaultScanPath;
    if (!repoPath) {
      alert("Scan the codebase first so the repository root is known.");
      return;
    }
    const file = selectedNode.data.source.file;
    const fnName = (selectedNode.data.functionName || "").split(".").pop();

    let args;
    try {
      args = JSON.parse(runArgsDraftFor(selectedNode, selectedState) || "[]");
    } catch (error) {
      alert(`Args must be a JSON array: ${error.message}`);
      return;
    }
    if (!Array.isArray(args)) {
      alert("Args must be a JSON array — one entry per parameter.");
      return;
    }

    const consentKey = `function-flow:run-consent:${repoPath}`;
    if (!localStorage.getItem(consentKey)) {
      const accepted = confirm(
        `Run ${fnName}() from ${file}?\n\nThis executes your project's code with its real environment — database writes, network calls and any other side effects WILL happen.\n\nOK runs it now and remembers this choice for this project.`
      );
      if (!accepted) return;
      localStorage.setItem(consentKey, "yes");
    }

    setRunBusy(true);
    try {
      const run = await api.run({
        path: repoPath,
        branch: activeDocument.scan?.branch,
        file,
        fn: fnName,
        args,
      });
      const applied = applyRunOverlay(run);
      setLastRun({ ...run, fn: fnName, applied, at: new Date().toLocaleTimeString() });
    } catch (error) {
      setLastRun({ ok: false, fn: fnName, error: error.message, events: [], applied: false });
    } finally {
      setRunBusy(false);
    }
  }

  function selectedTitle() {
    if (!selectedNode) return "No node selected";
    if (selectedNode.type !== "functionNode") return nodeDisplayName(selectedNode);
    if (!selectedPart) return `${selectedNode.data.variableName}`;

    if (selectedPart.type === "arg") {
      const arg = selectedState.args.find((item) => item.id === selectedPart.id);
      return `Arg: ${arg?.name || ""}`;
    }
    if (selectedPart.type === "return") {
      const ret = selectedState.returns.find((item) => item.id === selectedPart.id);
      return `Return: ${ret?.name || ""}`;
    }
    if (selectedPart.type === "var") {
      return `Variable: ${selectedNode.data.variableName}`;
    }
    if (selectedPart.type === "function") {
      return `Function: ${selectedNode.data.functionName}`;
    }
    return `Inside ${selectedNode.data.functionName}`;
  }

  const gridColumns = `${leftCollapsed ? "0px" : "320px"} 1fr ${rightCollapsed ? "0px" : "370px"}`;

  const canvasContextValue = {
    document: activeDocument,
    setDocument: setActiveDocument,
    connectMode,
    setConnectMode,
    connectSourceId,
    setConnectSourceId,
    readOnly: false,
  };

  return (
    <CanvasContext.Provider value={canvasContextValue}>
    <div className="function-flow-page" style={{ gridTemplateColumns: gridColumns }}>
      {!leftCollapsed && (
      <aside className="left-panel">
        <div className="panel-titlebar">
          <h2>Canvas</h2>
          <button
            className="panel-collapse"
            title="Collapse panel"
            onClick={() => collapseLeftPanel(true)}
          >
            ⟨
          </button>
        </div>

        <div className="panel-actions">
          <button onClick={() => setScanOpen(true)}>Scan Codebase</button>
          <button onClick={() => setPasteOpen(true)}>Paste JSON</button>
          <button onClick={exportJson}>Export</button>
        </div>
        <p className="hint">
          Scan the project repository, then ask for a flow in plain language or pick discovered entrypoints.
        </p>

        {activeDocument.scan && (
          <div className="loaded-scan">
            <strong>{activeDocument.flows?.length || 1} loaded flow{activeDocument.flows?.length === 1 ? "" : "s"}</strong>
            <span>{activeDocument.scan.rootPath}</span>
            <span>
              {activeDocument.scan.branch || "folder"} · {activeDocument.scan.filesScanned} files
              {activeDocument.scan.includesUncommitted ? " · includes local changes" : ""}
            </span>
            {activeDocument.flows?.map((flow) => (
              <span className="loaded-flow-name" key={flow.id}>↳ {flow.label}</span>
            ))}
          </div>
        )}

        {envelopeIds.length > 0 && (
          <>
            <h3>Abstraction</h3>
            <div className="panel-actions">
              <button onClick={collapseAll}>Collapse all</button>
              <button onClick={expandTopLevel}>Open top level</button>
              <button onClick={expandAll}>Open everything</button>
            </div>
            <p className="hint">
              {docStats.total} function(s) · {docStats.folded} folded into {envelopeIds.length} envelope(s).
              Double-click any ⊕ node to open just that one.
            </p>
          </>
        )}

        <label>New node type</label>
        <select value={newNodeType} onChange={(event) => setNewNodeType(event.target.value)}>
          {NODE_TYPE_OPTIONS.map((option) => (
            <option key={option.type} value={option.type}>
              {option.label}
            </option>
          ))}
        </select>

        <div className="panel-actions">
          <button onClick={addNode}>Add Node</button>
          <button
            className={connectMode ? "active" : ""}
            onClick={() => {
              setConnectMode((value) => !value);
              setConnectSourceId("");
              setSelectedEdgeId("");
            }}
          >
            {connectMode ? "Connecting..." : "Connect Mode"}
          </button>
          <button onClick={deleteSelectedEdge} disabled={!selectedEdgeId}>
            Delete Wire
          </button>
          <button onClick={deleteSelectedNode} disabled={!selectedNode}>
            Delete Node
          </button>
        </div>

        {connectMode && (
          <p className="hint">
            Click a source node first, then a target node. Orange marks the source and green marks valid targets. You can also drag from a handle to connect.
          </p>
        )}

        <hr />

        <h3>Live Attach</h3>

        {!attach ? (
          <>
            <label>Inspector URL</label>
            <input
              value={inspectUrl}
              onChange={(event) => setInspectUrl(event.target.value)}
              placeholder="http://127.0.0.1:9229"
            />
            <div className="panel-actions">
              <button
                className="active"
                onClick={startAttach}
                disabled={!canvasSymbolIds.length}
              >
                ◉ Attach & record
              </button>
            </div>
            <p className="hint">
              Start your app with <code>node --inspect</code>, then attach: every function on this
              canvas is probed and lights up as the real process runs. Your code is not modified.
            </p>
          </>
        ) : (
          <>
            <div className="live-status">
              <span className={`live-dot ${attach.status === "recording" ? "on" : ""}`} />
              <strong>
                {attach.status === "recording" ? "Recording" : attach.status} · {liveHits.length} hit(s)
              </strong>
              <small>
                {attach.probed} probe(s) armed
                {attach.pending > 0 ? ` · ${attach.pending} waiting for their module to load` : ""}
              </small>
              {attach.target && <small className="live-target">{attach.target}</small>}
            </div>

            {liveHits.length > 0 && (
              <div className="live-feed">
                {liveHits.slice(0, 6).map((hit) => (
                  <button
                    key={hit.seq}
                    className="live-feed-row"
                    onClick={() => {
                      focusNode(hit.symbolId);
                      setActiveDocument((doc) => ({
                        ...doc,
                        selectedNodeId: hit.symbolId,
                        selectedPart: { type: "extra" },
                      }));
                    }}
                  >
                    <strong>{hit.fn}()</strong>
                    <code>{formatValue(hit.args)?.slice(0, 90)}</code>
                  </button>
                ))}
              </div>
            )}

            <div className="panel-actions">
              <button onClick={applyLiveCapture} disabled={!liveHits.length}>
                Write values to canvas
              </button>
              <button onClick={stopAttach}>Stop recording</button>
            </div>
            <p className="hint">
              Exercise your app (send a request, a message, a job) and watch the nodes pulse.
            </p>
          </>
        )}

        {attachError && <p className="scan-error">{attachError}</p>}

        {lastRun && (
          <>
            <hr />
            <h3>Last Run</h3>
            <div className="loaded-scan">
              <strong>
                {lastRun.fn}() — {lastRun.ok ? "completed" : lastRun.timedOut ? "timed out" : "failed"}
              </strong>
              <span>
                {(lastRun.events || []).filter((event) => event.kind === "call").length} call(s) captured
                {lastRun.applied ? " · values written to node states" : ""}
              </span>
              {lastRun.done && <span>result: {formatValue(lastRun.done.result)?.slice(0, 160)}</span>}
              {lastRun.error && <span className="scan-error">{String(lastRun.error).slice(0, 200)}</span>}
              {lastRun.stderr && !lastRun.ok && (
                <span className="scan-error">{lastRun.stderr.slice(0, 200)}</span>
              )}
            </div>
            {lastRun.applied && (
              <div className="panel-actions">
                <button onClick={playAnimation}>Play captured run</button>
              </div>
            )}
          </>
        )}

        <hr />

        <h3>Flow Animation</h3>

        <div className="panel-actions">
          <button
            className={isPlaying ? "active" : ""}
            onClick={isPlaying ? pauseAnimation : playAnimation}
            disabled={!animSequence.length}
          >
            {isPlaying ? "Pause" : animIndex >= 0 ? "Resume" : "Play Flow"}
          </button>
          <button onClick={() => stepAnimation(-1)} disabled={!animSequence.length}>
            Prev
          </button>
          <button onClick={() => stepAnimation(1)} disabled={!animSequence.length}>
            Next
          </button>
          <button onClick={stopAnimation} disabled={animIndex < 0 && !isPlaying}>
            Stop
          </button>
        </div>

        <p className="hint">
          {animSequence.length
            ? animIndex >= 0
              ? `Step ${animIndex + 1} of ${animSequence.length}.`
              : `${animSequence.length} steps. Opens envelopes you expanded; collapsed detail is skipped.`
            : "Add nodes to animate the flow."}
        </p>
      </aside>
      )}

      <main className="flow-canvas">
        {leftCollapsed && (
          <button
            className="panel-reveal left"
            title="Show left panel"
            onClick={() => collapseLeftPanel(false)}
          >
            ⟩
          </button>
        )}
        {rightCollapsed && (
          <button
            className="panel-reveal right"
            title="Show right panel"
            onClick={() => collapseRightPanel(false)}
          >
            ⟨
          </button>
        )}

        {animIndex >= 0 && (
          <div className="anim-status">
            <button
              className={isPlaying ? "active" : ""}
              onClick={isPlaying ? pauseAnimation : playAnimation}
            >
              {isPlaying ? "❚❚" : "▶"}
            </button>
            <button onClick={() => stepAnimation(-1)}>‹</button>
            <button onClick={() => stepAnimation(1)}>›</button>
            <button onClick={stopAnimation}>✕</button>
            <span className="anim-status-label">
              {animIndex + 1} / {animSequence.length}
            </span>
          </div>
        )}

        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onInit={(instance) => {
            rfRef.current = instance;
            instance.fitView({ padding: 0.2 });
          }}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={handleNodeClick}
          onNodeDoubleClick={onNodeDoubleClick}
          onEdgeClick={handleEdgeClick}
          onPaneClick={handlePaneClick}
          deleteKeyCode={["Backspace", "Delete"]}
          elevateEdgesOnSelect
          fitView
        >
          <Background />
          <Controls />
          <MiniMap pannable zoomable />
        </ReactFlow>
      </main>

      {!rightCollapsed && (
      <aside className="right-panel">
        <div className="panel-titlebar">
          <h2>Notes</h2>
          <button
            className="panel-collapse"
            title="Collapse panel"
            onClick={() => collapseRightPanel(true)}
          >
            ⟩
          </button>
        </div>

        {selectedEdge ? (
          <>
            <div className="selected-box">
              <p>Data flowing across this connection</p>
              <small>{selectedEdge.source} → {selectedEdge.target}</small>
            </div>
            <div className="detail-editor">
              <label>Edge label</label>
              <input
                value={selectedEdge.label || ""}
                onChange={(event) => updateSelectedEdgeLabel(event.target.value)}
                placeholder="What value or action crosses this edge?"
              />
            </div>
            {selectedEdge.data?.flow && (
              <div className="edge-flow-details">
                <div>
                  <span>Inputs</span>
                  <code>{selectedEdge.data.flow.arguments?.join(", ") || "unknown"}</code>
                </div>
                <div>
                  <span>Result</span>
                  <code>{selectedEdge.data.flow.result || "side effect / unknown"}</code>
                </div>
                <div>
                  <span>Evidence</span>
                  <code>{selectedEdge.data.flow.evidence || "not recorded"}</code>
                </div>
                <div>
                  <span>Confidence</span>
                  <code>{Math.round((selectedEdge.data.flow.confidence || 0) * 100)}%</code>
                </div>
              </div>
            )}
            {selectedEdge.data?.flow?.bundled && (
              <div className="bundle-details">
                <p>{selectedEdge.data.flow.bundled.count} calls folded into this wire</p>
                {selectedEdge.data.flow.bundled.calls.map((call, index) => (
                  <div key={index} className="bundle-call">
                    <strong>{call.label}</strong>
                    <code>{call.evidence}</code>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : selectedNode ? (
          <>
            <div className="selected-box">
              <p>{selectedTitle()}</p>
              {selectedNode.type === "functionNode" && (
                <small>
                  Current state: <b>{selectedState?.name}</b>
                </small>
              )}
            </div>

            {selectedNode.data?.source && (
              <div className="source-box">
                <span>Source</span>
                <code>
                  {selectedNode.data.source.file}:{selectedNode.data.source.line}
                </code>
              </div>
            )}

            {selectedNode.data?.abstract && (
              <div className="source-box">
                <span>Abstraction</span>
                <code>{selectedNode.data.abstract.functions} inner function(s) folded here</code>
              </div>
            )}

            {selectedNode.type === "functionNode" && selectedNode.data?.source?.file && (
              <div className="run-box">
                <label>Run this function · args as a JSON array</label>
                <textarea
                  className="run-args"
                  spellCheck={false}
                  value={runArgsDraftFor(selectedNode, selectedState)}
                  onChange={(event) =>
                    setRunArgsByNode((current) => ({
                      ...current,
                      [selectedNode.id]: event.target.value,
                    }))
                  }
                />
                <div className="panel-actions">
                  <button className="active" disabled={runBusy} onClick={runSelectedFunction}>
                    {runBusy ? "Running…" : "▶ Run with tracing"}
                  </button>
                </div>
                <p className="hint">
                  Executes your real code in a child process (side effects included) and lays the
                  captured values onto the diagram as a new state per node.
                </p>
              </div>
            )}

            <div className="panel-actions">
              {selectedNode.type === "functionNode" && (
                <>
                  <button onClick={addArg}>Add Arg</button>
                  <button onClick={addReturn}>Add Return</button>
                  <button onClick={() => createNodeState(selectedNode.id)}>New State</button>
                  <button
                    onClick={() => ensureChildStateForParent(selectedNode.id)}
                    title="Give every downstream node a state linked to this node's current state"
                  >
                    Create Child States
                  </button>
                </>
              )}
              <button onClick={toggleInnerFlow}>
                {selectedNode.data?.subflow?.nodes?.length ? "Remove Inner Flow" : "Add Inner Flow"}
              </button>
            </div>

            {selectedNode.type === "functionNode" && selectedNode.data.states?.length > 1 && (
              <div className="detail-editor">
                <label>State</label>
                <select
                  value={selectedStateByNodeId[selectedNode.id] || selectedNode.data.states[0].id}
                  onChange={(event) => selectNodeState(selectedNode.id, event.target.value)}
                >
                  {selectedNode.data.states.map((state) => (
                    <option key={state.id} value={state.id}>
                      {state.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {selectedNode.type === "functionNode" ? (
              <>
                {(selectedPart?.type === "var" || selectedPart?.type === "function") && (
                  <div className="detail-editor">
                    <label>Variable</label>
                    <input
                      value={selectedNode.data.variableName}
                      onChange={(event) =>
                        updateSelectedNodeField("variableName", event.target.value)
                      }
                      placeholder="variable name"
                    />

                    <label>Function</label>
                    <input
                      value={selectedNode.data.functionName}
                      onChange={(event) =>
                        updateSelectedNodeField("functionName", event.target.value)
                      }
                      placeholder="function name"
                    />
                  </div>
                )}

                {(selectedPart?.type === "arg" || selectedPart?.type === "return") && (
                  <div className="detail-editor">
                    <label>Name</label>
                    <input
                      value={selectedEntry?.name || ""}
                      onChange={(event) => updateSelectedEntryField("name", event.target.value)}
                      placeholder={selectedPart.type === "arg" ? "arg name" : "return name"}
                    />

                    <label>Specification</label>
                    <input
                      value={selectedEntry?.spec || ""}
                      onChange={(event) => updateSelectedEntryField("spec", event.target.value)}
                      placeholder={
                        selectedPart.type === "arg"
                          ? "number | string | userId | etc."
                          : "User | boolean | Result[] | etc."
                      }
                    />
                  </div>
                )}

                <textarea
                  value={getSelectedNote()}
                  onChange={(event) => updateSelectedNote(event.target.value)}
                  placeholder={
                    selectedPart?.type === "arg"
                      ? "Paste the actual runtime value or logs for this arg..."
                      : selectedPart?.type === "return"
                        ? "Paste the actual runtime value or logs for this return..."
                        : "Paste inside-function logs or notes here..."
                  }
                />

                <div className="notes-help">
                  <p>Arg and return names/specs are edited above. The large box is for actual values and logs.</p>
                  <p>
                    Highlighted variable: <b>{activeDocument.highlightedVar || "none"}</b>
                  </p>
                </div>
              </>
            ) : (
              <>
                <div className="detail-editor">
                  {selectedNode.type === "databaseNode" && (
                    <>
                      <label>Label</label>
                      <input
                        value={selectedNode.data.label || ""}
                        onChange={(e) => updateSelectedNodeField("label", e.target.value)}
                        placeholder="table / store name"
                      />
                      <label>Engine</label>
                      <input
                        value={selectedNode.data.engine || ""}
                        onChange={(e) => updateSelectedNodeField("engine", e.target.value)}
                        placeholder="PostgreSQL | Redis | ..."
                      />
                      <label>Description</label>
                      <input
                        value={selectedNode.data.description || ""}
                        onChange={(e) => updateSelectedNodeField("description", e.target.value)}
                      />
                    </>
                  )}
                  {selectedNode.type === "externalNode" && (
                    <>
                      <label>Label</label>
                      <input
                        value={selectedNode.data.label || ""}
                        onChange={(e) => updateSelectedNodeField("label", e.target.value)}
                        placeholder="endpoint / service name"
                      />
                      <label>Service</label>
                      <input
                        value={selectedNode.data.service || ""}
                        onChange={(e) => updateSelectedNodeField("service", e.target.value)}
                        placeholder="Paystack | dockporter-ai | ..."
                      />
                      <label>Description</label>
                      <input
                        value={selectedNode.data.description || ""}
                        onChange={(e) => updateSelectedNodeField("description", e.target.value)}
                      />
                    </>
                  )}
                  {selectedNode.type === "variableNode" && (
                    <>
                      <label>Name</label>
                      <input
                        value={selectedNode.data.name || ""}
                        onChange={(e) => updateSelectedNodeField("name", e.target.value)}
                      />
                      <label>Type</label>
                      <input
                        value={selectedNode.data.valueType || ""}
                        onChange={(e) => updateSelectedNodeField("valueType", e.target.value)}
                        placeholder="string | number | UUID | ..."
                      />
                      <label>Value</label>
                      <input
                        value={selectedNode.data.value ?? ""}
                        onChange={(e) => updateSelectedNodeField("value", e.target.value)}
                      />
                    </>
                  )}
                  {selectedNode.type === "objectNode" && (
                    <>
                      <label>Name</label>
                      <input
                        value={selectedNode.data.name || ""}
                        onChange={(e) => updateSelectedNodeField("name", e.target.value)}
                      />
                      <label>Class</label>
                      <input
                        value={selectedNode.data.className || ""}
                        onChange={(e) => updateSelectedNodeField("className", e.target.value)}
                        placeholder="Payment | RequestDTO | ..."
                      />
                    </>
                  )}
                  {selectedNode.type === "moduleNode" && (
                    <>
                      <label>Label</label>
                      <input
                        value={selectedNode.data.label || ""}
                        onChange={(e) => updateSelectedNodeField("label", e.target.value)}
                        placeholder="module / group name"
                      />
                      <label>Description</label>
                      <input
                        value={selectedNode.data.description || ""}
                        onChange={(e) => updateSelectedNodeField("description", e.target.value)}
                      />
                    </>
                  )}
                </div>

                <textarea
                  value={selectedNode.data.note || ""}
                  onChange={(e) => updateSelectedNodeField("note", e.target.value)}
                  placeholder="Notes, payloads, or logs for this node..."
                />
              </>
            )}
          </>
        ) : (
          <p className="hint">Click a node, arg, return, or wire.</p>
        )}
      </aside>
      )}

      {scanOpen && (
        <div className="modal-overlay" onClick={() => setScanOpen(false)}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <h2>Turn the codebase into flows</h2>
            <p className="modal-intro">
              The repository is indexed locally. Ask for a flow in plain language, select one or more
              discovered entrypoints, then load the grounded diagram.
            </p>

            <label>Local project path</label>
            <div className="scan-row">
              <input
                value={scanPath}
                onChange={(event) => {
                  setScanPath(event.target.value);
                  setScanInfo(null);
                  setScanCatalog(null);
                  setSelectedScanFlows([]);
                  setScanError("");
                }}
                placeholder="/Users/apple/Desktop/my-app"
              />
              <button onClick={inspectCodebase} disabled={Boolean(scanBusy)}>
                {scanBusy === "inspect" ? "Analyzing..." : "Analyze repository"}
              </button>
            </div>

            {scanInfo && (
              <div className="scan-summary">
                <strong>{scanInfo.name}</strong>
                <span>{scanInfo.rootPath}</span>
                {scanInfo.isGit ? (
                  <span>
                    {scanInfo.currentBranch || "detached"} ·{" "}
                    {scanInfo.status?.dirty
                      ? `${scanInfo.status.count} changed file(s)`
                      : "clean"}
                  </span>
                ) : (
                  <span>plain folder</span>
                )}
                {scanCatalog?.stats && (
                  <span>
                    {scanCatalog.stats.files} source files · {scanCatalog.stats.symbols} functions ·{" "}
                    {scanCatalog.stats.calls} resolved calls
                    {scanCatalog.cached ? " · cached index" : ""}
                  </span>
                )}
                {scanCatalog?.truncated && <span>Scan limit reached; results cover only the indexed files.</span>}
                {scanCatalog?.errors?.length > 0 && (
                  <span>{scanCatalog.errors.length} file(s) could not be parsed and were skipped.</span>
                )}
              </div>
            )}

            <label>Branch</label>
            <select
              value={scanBranch}
              onChange={(event) => {
                setScanBranch(event.target.value);
                setScanCatalog(null);
                setSelectedScanFlows([]);
              }}
              disabled={!scanInfo?.isGit}
            >
              {!scanInfo?.isGit && <option value="">Current folder</option>}
              {scanInfo?.isGit && (
                <option value={scanInfo.currentBranch}>
                  {scanInfo.currentBranch} (working tree)
                </option>
              )}
              {scanInfo?.branches
                ?.filter((branch) => branch.name !== scanInfo.currentBranch)
                .map((branch) => (
                  <option key={branch.name} value={branch.name}>
                    {branch.name} ({branch.type})
                  </option>
                ))}
            </select>

            <label>What flow do you want to diagram?</label>
            <input
              className="scan-query"
              value={scanQuery}
              onChange={(event) => setScanQuery(event.target.value)}
              placeholder="e.g. show me the payment flow"
            />
            <p className="hint">
              Naming a folded function here also opens its envelope on load.
            </p>

            {scanCatalog?.suggestions?.length > 0 && (
              <div className="scan-suggestions">
                {scanCatalog.suggestions.slice(0, 4).map((suggestion) => (
                  <button key={suggestion} type="button" onClick={() => setScanQuery(suggestion)}>
                    {suggestion}
                  </button>
                ))}
              </div>
            )}

            {scanInfo && (
              <div className="panel-actions">
                <button onClick={discoverCodebase} disabled={Boolean(scanBusy)}>
                  {scanBusy === "discover" ? "Refreshing flows..." : "Refresh discovered flows"}
                </button>
              </div>
            )}

            {scanCatalog?.flows?.length > 0 && (
              <div className="scan-catalog">
                <div className="scan-catalog-head">
                  <strong>Discovered flows</strong>
                  <span>{selectedScanFlows.length ? `${selectedScanFlows.length} selected` : "prompt decides"}</span>
                </div>
                {scanCatalog.flows.slice(0, 30).map((flow) => (
                  <label className="scan-flow-option" key={flow.id}>
                    <input
                      type="checkbox"
                      checked={selectedScanFlows.includes(flow.id)}
                      onChange={() => toggleScanFlow(flow.id)}
                    />
                    <span>
                      <strong>{flow.label}</strong>
                      <small>
                        {flow.kind} · {flow.file}:{flow.line} · {flow.nodeCount} function(s)
                        {flow.databaseCount ? ` · ${flow.databaseCount} DB` : ""}
                        {flow.externalCount ? ` · ${flow.externalCount} external` : ""}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
            )}

            {scanError && <p className="scan-error">{scanError}</p>}

            <div className="panel-actions">
              <button
                className="active"
                onClick={scanCodebase}
                disabled={Boolean(scanBusy) || !scanPath.trim()}
              >
                {scanBusy === "scan"
                  ? "Building diagram..."
                  : selectedScanFlows.length
                    ? `Load ${selectedScanFlows.length} selected flow${selectedScanFlows.length === 1 ? "" : "s"}`
                    : "Generate best matching flow"}
              </button>
              <button onClick={() => setScanOpen(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {pasteOpen && (
        <div className="modal-overlay" onClick={() => setPasteOpen(false)}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <h2>Paste JSON</h2>
            <p className="hint">
              Paste a document ({"{ nodes, edges }"} or {"{ name, document }"}). Leave “attach
              to” empty to load it as a fresh canvas, or pick a function to drop it in as that
              function’s inner flow.
            </p>

            <label>Attach to function (optional)</label>
            <select
              value={pasteAttachTo}
              onChange={(event) => setPasteAttachTo(event.target.value)}
            >
              <option value="">— Load as new canvas —</option>
              {functionTargets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.label}
                </option>
              ))}
            </select>

            <textarea
              className="paste-area"
              value={pasteText}
              onChange={(event) => setPasteText(event.target.value)}
              placeholder='{ "nodes": [...], "edges": [...] }'
            />

            <div className="panel-actions">
              <button className="active" onClick={applyPaste} disabled={!pasteText.trim()}>
                Load
              </button>
              <button onClick={() => setPasteOpen(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </CanvasContext.Provider>
  );
}
