import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Link, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { createClient } from "@supabase/supabase-js";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  applyNodeChanges,
  applyEdgeChanges,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const isSupabaseConfigured = Boolean(supabaseUrl && supabaseKey);
const supabase = isSupabaseConfigured ? createClient(supabaseUrl, supabaseKey) : null;

const FlowContext = createContext(null);

function uid(prefix = "id") {
  return `${prefix}-${crypto.randomUUID()}`;
}

function emptyDocument() {
  const nodeId = uid("fn");
  const stateId = uid("state");

  return {
    nodes: [
      {
        id: nodeId,
        type: "functionNode",
        position: { x: 220, y: 180 },
        data: {
          variableName: "a",
          functionName: "getUser",
          states: [
            {
              id: stateId,
              name: "State 1",
              parentStateKey: null,
              args: [
                {
                  id: uid("arg"),
                  name: "userId",
                  spec: "",
                  note: "Paste arg log here.",
                },
              ],
              returns: [
                {
                  id: uid("ret"),
                  name: "user",
                  spec: "",
                  note: "Paste return log here.",
                },
              ],
              extraNote: "Paste inside-function logs here.",
            },
          ],
        },
      },
    ],
    edges: [],
    selectedStateByNodeId: {
      [nodeId]: stateId,
    },
  };
}

function normalizeProject(project) {
  return {
    ...project,
    id: String(project.id),
  };
}

function folderIconSvg() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M3 7.5a2.5 2.5 0 0 1 2.5-2.5h4.2l1.65 1.9h7.15A2.5 2.5 0 0 1 21 9.4v7.1A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z"
        fill="currentColor"
        opacity="0.18"
      />
      <path
        d="M3 9.4A2.4 2.4 0 0 1 5.4 7h5.04l1.55 1.8h6.61A2.4 2.4 0 0 1 21 11.2v5.4a2.4 2.4 0 0 1-2.4 2.4H5.4A2.4 2.4 0 0 1 3 16.6z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function projectIconSvg() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M7 3.75h7.4L19 8.35V19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5.75a2 2 0 0 1 2-2z"
        fill="currentColor"
        opacity="0.14"
      />
      <path
        d="M14 3.75V8.5h4.75M8 12h8M8 15.5h8M8 8.5h3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14 3.75h.15L18.75 8.35v10.4a2 2 0 0 1-2 2H7.25a2 2 0 0 1-2-2V5.75a2 2 0 0 1 2-2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function countProjectStats(document) {
  const nodes = document?.nodes || [];
  const edges = document?.edges || [];
  const states = nodes.reduce((total, node) => total + (node.data?.states?.length || 0), 0);

  return {
    nodes: nodes.length,
    edges: edges.length,
    states,
  };
}

function buildPreviewFlow(document) {
  const nodes = (document?.nodes || []).map((node) => ({
    id: node.id,
    position: node.position || { x: 0, y: 0 },
    data: {
      label: `${node.data?.variableName || "var"} = ${node.data?.functionName || "fn"}()`,
    },
    draggable: false,
    selectable: false,
  }));

  const edges = (document?.edges || []).map((edge) => ({
    ...edge,
    type: "step",
    selectable: false,
    animated: false,
  }));

  return { nodes, edges };
}

function getActiveState(node, selectedStateByNodeId) {
  const stateId = selectedStateByNodeId[node.id];
  return node.data.states.find((state) => state.id === stateId) || node.data.states[0];
}

function createStateForNode({ node, name, parentStateKey = null }) {
  return {
    id: uid("state"),
    name: name || `State ${node.data.states.length + 1}`,
    parentStateKey,
    args: [
      {
        id: uid("arg"),
        name: "arg",
        spec: "",
        note: "",
      },
    ],
    returns: [
      {
        id: uid("ret"),
        name: "result",
        spec: "",
        note: "",
      },
    ],
    extraNote: "",
  };
}

function getSelectedEntry(selectedState, selectedPart) {
  if (!selectedState || !selectedPart) return null;

  if (selectedPart.type === "arg") {
    return selectedState.args.find((arg) => arg.id === selectedPart.id) || null;
  }

  if (selectedPart.type === "return") {
    return selectedState.returns.find((ret) => ret.id === selectedPart.id) || null;
  }

  return null;
}

function getDownstreamNodeIds(sourceId, edges) {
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

function FlowProvider({ children }) {
  const [workspaces, setWorkspaces] = useState([]);
  const [projects, setProjects] = useState([]);
  const [allProjects, setAllProjects] = useState([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState("");
  const [activeProjectId, setActiveProjectId] = useState("");
  const [documentCache, setDocumentCache] = useState({});
  const [isLoading, setIsLoading] = useState(false);
  const [connectMode, setConnectMode] = useState(false);
  const [connectSourceId, setConnectSourceId] = useState("");

  const activeDocument = useMemo(() => {
    if (!activeProjectId) return emptyDocument();
    return documentCache[activeProjectId] || emptyDocument();
  }, [activeProjectId, documentCache]);

  function setActiveDocument(updater) {
    if (!activeProjectId) return;

    setDocumentCache((current) => {
      const previous = current[activeProjectId] || emptyDocument();
      const next = typeof updater === "function" ? updater(previous) : updater;

      return {
        ...current,
        [activeProjectId]: next,
      };
    });
  }

  function mergeProjectsIntoCache(projectList) {
    const cacheUpdates = {};

    for (const project of projectList) {
      cacheUpdates[project.id] = project.document || emptyDocument();
    }

    setDocumentCache((current) => ({
      ...current,
      ...cacheUpdates,
    }));
  }

  async function loadAllProjects() {
    if (!supabase) return [];

    const { data, error } = await supabase
      .from("projects")
      .select("*")
      .order("updated_at", { ascending: false });

    if (error) {
      alert(error.message);
      return [];
    }

    const normalizedProjects = (data || []).map(normalizeProject);
    setAllProjects(normalizedProjects);
    mergeProjectsIntoCache(normalizedProjects);
    return normalizedProjects;
  }

  async function loadWorkspaces() {
    if (!supabase) return;

    setIsLoading(true);

    const { data, error } = await supabase
      .from("workspaces")
      .select("*")
      .order("created_at", { ascending: true });

    setIsLoading(false);

    if (error) {
      alert(error.message);
      return;
    }

    setWorkspaces(data || []);
    const projectList = await loadAllProjects();

    if (!activeWorkspaceId && data?.[0]) {
      setActiveWorkspaceId(data[0].id);
      const workspaceProjects = projectList.filter(
        (project) => project.workspace_id === data[0].id
      );
      setProjects(workspaceProjects);
      setActiveProjectId(workspaceProjects[0]?.id || "");
    }
  }

  async function loadProjects(workspaceId) {
    if (!supabase || !workspaceId) return;

    setIsLoading(true);

    const { data, error } = await supabase
      .from("projects")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: true });

    setIsLoading(false);

    if (error) {
      alert(error.message);
      return;
    }

    const normalizedProjects = (data || []).map(normalizeProject);

    setProjects(normalizedProjects);
    mergeProjectsIntoCache(normalizedProjects);
    setAllProjects((current) => {
      const otherProjects = current.filter((project) => project.workspace_id !== workspaceId);
      return [...normalizedProjects, ...otherProjects].sort(
        (a, b) => new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0)
      );
    });

    if (normalizedProjects[0]) {
      setActiveProjectId(normalizedProjects[0].id);
    } else {
      setActiveProjectId("");
    }
  }

  async function createWorkspace() {
    if (!supabase) return;

    const name = prompt("Workspace name?");
    if (!name) return;

    const { data, error } = await supabase
      .from("workspaces")
      .insert({ name })
      .select()
      .single();

    if (error) {
      alert(error.message);
      return;
    }

    setWorkspaces((current) => [...current, data]);
    setActiveWorkspaceId(data.id);
    setProjects([]);
    setActiveProjectId("");
  }

  async function createProject() {
    if (!supabase) return;

    if (!activeWorkspaceId) {
      alert("Create/select a workspace first.");
      return;
    }

    const name = prompt("Project name?");
    if (!name) return;

    const document = emptyDocument();

    const { data, error } = await supabase
      .from("projects")
      .insert({
        workspace_id: activeWorkspaceId,
        name,
        document,
      })
      .select()
      .single();

    if (error) {
      alert(error.message);
      return;
    }

    const normalizedProject = normalizeProject(data);

    setProjects((current) => [...current, normalizedProject]);
    setAllProjects((current) => [normalizedProject, ...current]);
    setDocumentCache((current) => ({
      ...current,
      [normalizedProject.id]: document,
    }));
    setActiveProjectId(normalizedProject.id);
  }

  async function saveProject() {
    if (!supabase || !activeProjectId) return;

    const document = documentCache[activeProjectId] || emptyDocument();

    const { error } = await supabase
      .from("projects")
      .update({
        document,
        updated_at: new Date().toISOString(),
      })
      .eq("id", activeProjectId);

    if (error) {
      alert(error.message);
      return;
    }

    alert("Saved.");
  }

  async function importProject(file) {
    if (!supabase || !file || !activeWorkspaceId) return;

    const text = await file.text();
    const parsed = JSON.parse(text);

    const name = parsed.name || `Imported Project ${projects.length + 1}`;
    const document = parsed.document || parsed;

    const { data, error } = await supabase
      .from("projects")
      .insert({
        workspace_id: activeWorkspaceId,
        name,
        document,
      })
      .select()
      .single();

    if (error) {
      alert(error.message);
      return;
    }

    const normalizedProject = normalizeProject(data);

    setProjects((current) => [...current, normalizedProject]);
    setAllProjects((current) => [normalizedProject, ...current]);
    setDocumentCache((current) => ({
      ...current,
      [normalizedProject.id]: document,
    }));
    setActiveProjectId(normalizedProject.id);
  }

  function exportProject() {
    if (!activeProjectId) return;

    const project = projects.find((item) => item.id === activeProjectId);
    const payload = {
      name: project?.name || "Exported Project",
      document: documentCache[activeProjectId] || emptyDocument(),
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });

    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${payload.name}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const value = {
    workspaces,
    projects,
    allProjects,
    documentCache,
    activeWorkspaceId,
    activeProjectId,
    activeDocument,
    isLoading,
    setActiveWorkspaceId,
    setActiveProjectId,
    setActiveDocument,
    connectMode,
    connectSourceId,
    setConnectMode,
    setConnectSourceId,
    loadWorkspaces,
    loadProjects,
    loadAllProjects,
    createWorkspace,
    createProject,
    saveProject,
    importProject,
    exportProject,
  };

  useEffect(() => {
    if (supabase) {
      void loadWorkspaces();
    }
  }, []);

  return <FlowContext.Provider value={value}>{children}</FlowContext.Provider>;
}

function useFlowStore() {
  const context = useContext(FlowContext);
  if (!context) throw new Error("useFlowStore must be used inside FlowProvider");
  return context;
}

function FunctionNode({ id, data, selected }) {
  const {
    activeDocument,
    setActiveDocument,
    connectMode,
    connectSourceId,
  } = useFlowStore();

  const selectedStateByNodeId = activeDocument.selectedStateByNodeId || {};
  const activeState = getActiveState({ id, data }, selectedStateByNodeId);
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
        node.id === id
          ? {
              ...node,
              data: {
                ...node.data,
                ...patch,
              },
            }
          : node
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

  return (
    <div
      className={`fn-node ${selected ? "selected" : ""} ${
        isHighlighted ? "highlighted" : ""
      } ${isConnectSource ? "connect-source" : ""} ${
        isConnectTarget ? "connect-target" : ""
      }`}
    >
      <Handle type="target" position={Position.Left} />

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

      <div className="fn-state-pill">{activeState?.name || "No state"}</div>

      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = {
  functionNode: FunctionNode,
};

function FunctionFlowPage() {
  const store = useFlowStore();
  const {
    workspaces,
    projects,
    activeWorkspaceId,
    activeProjectId,
    activeDocument,
    isLoading,
    setActiveWorkspaceId,
    setActiveProjectId,
    setActiveDocument,
    connectMode,
    connectSourceId,
    setConnectMode,
    setConnectSourceId,
    loadWorkspaces,
    loadProjects,
    createWorkspace,
    createProject,
    saveProject,
    importProject,
    exportProject,
  } = store;

  const [selectedEdgeId, setSelectedEdgeId] = useState("");

  const nodes = activeDocument.nodes || [];
  const edges = (activeDocument.edges || []).map((edge) => ({
    ...edge,
    selected: edge.id === selectedEdgeId,
  }));
  const selectedStateByNodeId = activeDocument.selectedStateByNodeId || {};

  const selectedNode = nodes.find((node) => node.id === activeDocument.selectedNodeId);
  const selectedState = selectedNode
    ? getActiveState(selectedNode, selectedStateByNodeId)
    : null;

  const selectedPart = activeDocument.selectedPart;
  const selectedEntry = getSelectedEntry(selectedState, selectedPart);

  if (!isSupabaseConfigured) {
    return (
      <div className="home-page">
        <h1>Supabase setup needed</h1>
        <p>
          Add <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> to
          your local env file, then restart Vite.
        </p>
      </div>
    );
  }

  const onNodesChange = useCallback(
    (changes) => {
      setActiveDocument((doc) => ({
        ...doc,
        nodes: applyNodeChanges(changes, doc.nodes || []),
      }));
    },
    [setActiveDocument]
  );

  const onEdgesChange = useCallback(
    (changes) => {
      const removedSelectedEdge = changes.some(
        (change) => change.type === "remove" && change.id === selectedEdgeId
      );

      setActiveDocument((doc) => ({
        ...doc,
        edges: applyEdgeChanges(changes, doc.edges || []),
      }));

      if (removedSelectedEdge) {
        setSelectedEdgeId("");
      }
    },
    [selectedEdgeId, setActiveDocument]
  );

  const onConnect = useCallback(
    (connection) => {
      if (!connection.source || !connection.target || connection.source === connection.target) {
        return;
      }

      const edgeId = `${connection.source}-${connection.target}-${Date.now()}`;

      setActiveDocument((doc) => ({
        ...doc,
        edges: [
          ...(doc.edges || []),
          {
            id: edgeId,
            source: connection.source,
            target: connection.target,
            type: "step",
            animated: true,
            label: "passes value/function",
          },
        ],
      }));

      setConnectSourceId("");
      setSelectedEdgeId(edgeId);
    },
    [setActiveDocument, setConnectSourceId]
  );

  function addNode() {
    const nodeId = uid("fn");
    const stateId = uid("state");

    const newNode = {
      id: nodeId,
      type: "functionNode",
      position: {
        x: 180 + nodes.length * 40,
        y: 140 + nodes.length * 40,
      },
      data: {
        variableName: `var${nodes.length + 1}`,
        functionName: `function${nodes.length + 1}`,
        states: [
          {
            id: stateId,
            name: "State 1",
            parentStateKey: null,
            args: [],
            returns: [],
            extraNote: "",
          },
        ],
      },
    };

    setActiveDocument((doc) => ({
      ...doc,
      nodes: [...(doc.nodes || []), newNode],
      selectedNodeId: nodeId,
      selectedStateByNodeId: {
        ...(doc.selectedStateByNodeId || {}),
        [nodeId]: stateId,
      },
    }));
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

    const edgeId = `${connectSourceId}-${node.id}-${Date.now()}`;

    setActiveDocument((doc) => ({
      ...doc,
      edges: [
        ...(doc.edges || []),
        {
          id: edgeId,
          source: connectSourceId,
          target: node.id,
          type: "step",
          animated: true,
          label: "passes value/function",
        },
      ],
    }));

    setConnectSourceId("");
  }

  function handleEdgeClick(event, edge) {
    event.stopPropagation();
    setSelectedEdgeId(edge.id);
    setActiveDocument((doc) => ({
      ...doc,
      selectedNodeId: "",
      selectedPart: null,
    }));
  }

  function handlePaneClick() {
    setSelectedEdgeId("");
    setConnectSourceId("");
  }

  function addArg() {
    if (!selectedNode || !selectedState) return;
    const nextArg = {
      id: uid("arg"),
      name: `arg${selectedState.args.length + 1}`,
      spec: "",
      note: "",
    };

    updateActiveState(selectedNode.id, {
      args: [
        ...selectedState.args,
        nextArg,
      ],
    });

    setActiveDocument((doc) => ({
      ...doc,
      selectedNodeId: selectedNode.id,
      selectedPart: { type: "arg", id: nextArg.id },
      highlightedVar: nextArg.name,
    }));
  }

  function addReturn() {
    if (!selectedNode || !selectedState) return;
    const nextReturn = {
      id: uid("ret"),
      name: `return${selectedState.returns.length + 1}`,
      spec: "",
      note: "",
    };

    updateActiveState(selectedNode.id, {
      returns: [
        ...selectedState.returns,
        nextReturn,
      ],
    });

    setActiveDocument((doc) => ({
      ...doc,
      selectedNodeId: selectedNode.id,
      selectedPart: { type: "return", id: nextReturn.id },
      highlightedVar: nextReturn.name,
    }));
  }

  function updateActiveState(nodeId, patch) {
    setActiveDocument((doc) => {
      const stateId = doc.selectedStateByNodeId?.[nodeId];

      return {
        ...doc,
        nodes: doc.nodes.map((node) => {
          if (node.id !== nodeId) return node;

          return {
            ...node,
            data: {
              ...node.data,
              states: node.data.states.map((state) =>
                state.id === stateId
                  ? {
                      ...state,
                      ...patch,
                    }
                  : state
              ),
            },
          };
        }),
      };
    });
  }

  function updateSelectedNote(value) {
    if (!selectedNode || !selectedState || !selectedPart) return;

    if (
      selectedPart.type === "extra" ||
      selectedPart.type === "var" ||
      selectedPart.type === "function"
    ) {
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

    if (
      selectedPart.type === "extra" ||
      selectedPart.type === "var" ||
      selectedPart.type === "function"
    ) {
      return selectedState.extraNote || "";
    }

    if (selectedPart.type === "arg") {
      return selectedState.args.find((arg) => arg.id === selectedPart.id)?.note || "";
    }

    if (selectedPart.type === "return") {
      return (
        selectedState.returns.find((ret) => ret.id === selectedPart.id)?.note || ""
      );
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
        setActiveDocument((doc) => ({
          ...doc,
          highlightedVar: value,
        }));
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
        setActiveDocument((doc) => ({
          ...doc,
          highlightedVar: value,
        }));
      }
    }
  }

  function updateSelectedNodeField(field, value) {
    if (!selectedNode) return;

    setActiveDocument((doc) => ({
      ...doc,
      nodes: doc.nodes.map((node) =>
        node.id === selectedNode.id
          ? {
              ...node,
              data: {
                ...node.data,
                [field]: value,
              },
            }
          : node
      ),
      highlightedVar:
        field === "variableName" ? value : doc.highlightedVar,
    }));
  }

  function deleteSelectedEdge() {
    if (!selectedEdgeId) return;

    setActiveDocument((doc) => ({
      ...doc,
      edges: (doc.edges || []).filter((edge) => edge.id !== selectedEdgeId),
    }));
    setSelectedEdgeId("");
    setConnectSourceId("");
  }

  function deleteSelectedNode() {
    if (!selectedNode) return;

    setActiveDocument((doc) => {
      const nextNodes = (doc.nodes || []).filter((node) => node.id !== selectedNode.id);
      const nextEdges = (doc.edges || []).filter(
        (edge) => edge.source !== selectedNode.id && edge.target !== selectedNode.id
      );
      const nextStateSelection = { ...(doc.selectedStateByNodeId || {}) };
      delete nextStateSelection[selectedNode.id];

      return {
        ...doc,
        nodes: nextNodes,
        edges: nextEdges,
        selectedNodeId: "",
        selectedPart: null,
        selectedStateByNodeId: nextStateSelection,
        highlightedVar:
          doc.highlightedVar === selectedNode.data.variableName ? "" : doc.highlightedVar,
      };
    });

    setSelectedEdgeId("");
    setConnectSourceId("");
  }

  function createNodeState(nodeId) {
    const node = nodes.find((item) => item.id === nodeId);
    if (!node) return;

    const parentEdges = edges.filter((edge) => edge.target === nodeId);
    const firstParentEdge = parentEdges[0];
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
      nodes: doc.nodes.map((item) =>
        item.id === nodeId
          ? {
              ...item,
              data: {
                ...item.data,
                states: [...item.data.states, newState],
              },
            }
          : item
      ),
      selectedStateByNodeId: {
        ...(doc.selectedStateByNodeId || {}),
        [nodeId]: newState.id,
      },
    }));
  }

  function selectNodeState(nodeId, stateId) {
    setActiveDocument((doc) => {
      const downstreamIds = getDownstreamNodeIds(nodeId, doc.edges || []);
      const nextSelection = {
        ...(doc.selectedStateByNodeId || {}),
        [nodeId]: stateId,
      };

      for (const childId of downstreamIds) {
        const childNode = doc.nodes.find((node) => node.id === childId);
        if (!childNode) continue;

        const directParentEdge = doc.edges.find((edge) => edge.target === childId);
        if (!directParentEdge) continue;

        const parentId = directParentEdge.source;
        const parentStateId = nextSelection[parentId];
        const parentStateKey = `${parentId}:${parentStateId}`;

        const linkedState = childNode.data.states.find(
          (state) => state.parentStateKey === parentStateKey
        );

        if (linkedState) {
          nextSelection[childId] = linkedState.id;
        }
      }

      return {
        ...doc,
        selectedStateByNodeId: nextSelection,
      };
    });
  }

  function ensureChildStateForParent(parentNodeId) {
    setActiveDocument((doc) => {
      const parentStateId = doc.selectedStateByNodeId?.[parentNodeId];
      if (!parentStateId) return doc;

      const childIds = getDownstreamNodeIds(parentNodeId, doc.edges || []);
      const parentStateKey = `${parentNodeId}:${parentStateId}`;

      const nextNodes = doc.nodes.map((node) => {
        if (!childIds.includes(node.id)) return node;

        const alreadyExists = node.data.states.some(
          (state) => state.parentStateKey === parentStateKey
        );

        if (alreadyExists) return node;

        const newState = createStateForNode({
          node,
          name: `For ${parentStateKey}`,
          parentStateKey,
        });

        return {
          ...node,
          data: {
            ...node.data,
            states: [...node.data.states, newState],
          },
        };
      });

      return {
        ...doc,
        nodes: nextNodes,
      };
    });
  }

  function selectedTitle() {
    if (!selectedNode) return "No node selected";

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

  return (
    <div className="function-flow-page">
      <aside className="left-panel">
        <h2>Function Flow</h2>

        <div className="panel-actions">
          <button onClick={loadWorkspaces}>Load</button>
          <button onClick={createWorkspace}>New Workspace</button>
          <button onClick={createProject}>New Project</button>
          <button onClick={saveProject}>Save</button>
        </div>

        <label>Workspace</label>
        <select
          value={activeWorkspaceId}
          onChange={async (event) => {
            setActiveWorkspaceId(event.target.value);
            await loadProjects(event.target.value);
          }}
        >
          <option value="">Select workspace</option>
          {workspaces.map((workspace) => (
            <option key={workspace.id} value={workspace.id}>
              {workspace.name}
            </option>
          ))}
        </select>

        <label>Project</label>
        <select
          value={activeProjectId}
          onChange={(event) => setActiveProjectId(event.target.value)}
        >
          <option value="">Select project</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>

        <div className="panel-actions">
          <button onClick={exportProject}>Export</button>

          <label className="import-button">
            Import
            <input
              type="file"
              accept="application/json"
              onChange={(event) => importProject(event.target.files?.[0])}
            />
          </label>
        </div>

        <hr />

        <div className="panel-actions">
          <button onClick={addNode}>Add Function Node</button>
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

        <h3>States</h3>

        <div className="state-list">
          {nodes.map((node) => (
            <div key={node.id} className="state-card">
              <strong>
                {node.data.variableName} = {node.data.functionName}()
              </strong>

              <select
                value={selectedStateByNodeId[node.id] || ""}
                onChange={(event) => selectNodeState(node.id, event.target.value)}
              >
                {node.data.states.map((state) => (
                  <option key={state.id} value={state.id}>
                    {state.name}
                  </option>
                ))}
              </select>

              <button onClick={() => createNodeState(node.id)}>New State</button>
              <button onClick={() => ensureChildStateForParent(node.id)}>
                Create Child States
              </button>
            </div>
          ))}
        </div>

        {isLoading && <p className="hint">Loading...</p>}

        <Link to="/" className="home-link">
          Back home
        </Link>
      </aside>

      <main className="flow-canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={handleNodeClick}
          onEdgeClick={handleEdgeClick}
          onPaneClick={handlePaneClick}
          deleteKeyCode={["Backspace", "Delete"]}
          fitView
        >
          <Background />
          <Controls />
          <MiniMap />
        </ReactFlow>
      </main>

      <aside className="right-panel">
        <h2>Notes</h2>

        {selectedNode ? (
          <>
            <div className="selected-box">
              <p>{selectedTitle()}</p>
              <small>
                Current state: <b>{selectedState?.name}</b>
              </small>
            </div>

            <div className="panel-actions">
              <button onClick={addArg}>Add Arg</button>
              <button onClick={addReturn}>Add Return</button>
            </div>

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
                  onChange={(event) =>
                    updateSelectedEntryField("name", event.target.value)
                  }
                  placeholder={
                    selectedPart.type === "arg" ? "arg name" : "return name"
                  }
                />

                <label>Specification</label>
                <input
                  value={selectedEntry?.spec || ""}
                  onChange={(event) =>
                    updateSelectedEntryField("spec", event.target.value)
                  }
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
                Highlighted variable:{" "}
                <b>{activeDocument.highlightedVar || "none"}</b>
              </p>
            </div>
          </>
        ) : (
          <p className="hint">Click a node, arg, return, or variable.</p>
        )}
      </aside>
    </div>
  );
}

function HomePage() {
  const navigate = useNavigate();
  const {
    workspaces,
    allProjects,
    documentCache,
    isLoading,
    activeWorkspaceId,
    setActiveWorkspaceId,
    setActiveProjectId,
    loadWorkspaces,
    loadProjects,
    createWorkspace,
    createProject,
  } = useFlowStore();

  const [expandedWorkspaceId, setExpandedWorkspaceId] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [showAllProjects, setShowAllProjects] = useState(false);

  const workspaceMap = useMemo(
    () => Object.fromEntries(workspaces.map((workspace) => [workspace.id, workspace])),
    [workspaces]
  );

  const projectsByWorkspace = useMemo(() => {
    const groups = {};

    for (const project of allProjects) {
      if (!groups[project.workspace_id]) groups[project.workspace_id] = [];
      groups[project.workspace_id].push(project);
    }

    return groups;
  }, [allProjects]);

  const recentProjects = useMemo(
    () =>
      [...allProjects]
        .sort(
          (a, b) =>
            new Date(b.updated_at || b.created_at || 0) -
            new Date(a.updated_at || a.created_at || 0)
        )
        .slice(0, 6),
    [allProjects]
  );

  const visibleProjects = useMemo(() => {
    if (showAllProjects) return allProjects;
    if (expandedWorkspaceId) return projectsByWorkspace[expandedWorkspaceId] || [];
    return recentProjects;
  }, [allProjects, expandedWorkspaceId, projectsByWorkspace, recentProjects, showAllProjects]);

  const selectedProject =
    allProjects.find((project) => project.id === selectedProjectId) || visibleProjects[0] || null;

  useEffect(() => {
    if (!workspaces.length && isSupabaseConfigured) {
      void loadWorkspaces();
    }
  }, [loadWorkspaces, workspaces.length]);

  useEffect(() => {
    if (!expandedWorkspaceId && workspaces[0]) {
      setExpandedWorkspaceId(activeWorkspaceId || workspaces[0].id);
    }
  }, [activeWorkspaceId, expandedWorkspaceId, workspaces]);

  useEffect(() => {
    if (!selectedProjectId && visibleProjects[0]) {
      setSelectedProjectId(visibleProjects[0].id);
    }
  }, [selectedProjectId, visibleProjects]);

  useEffect(() => {
    function onKeyDown(event) {
      if (
        event.target instanceof HTMLElement &&
        ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)
      ) {
        return;
      }

      if (!visibleProjects.length) return;

      const currentIndex = Math.max(
        0,
        visibleProjects.findIndex((project) => project.id === selectedProject?.id)
      );

      if (event.key === "ArrowDown") {
        event.preventDefault();
        const nextProject = visibleProjects[(currentIndex + 1) % visibleProjects.length];
        setSelectedProjectId(nextProject.id);
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        const nextProject =
          visibleProjects[
            (currentIndex - 1 + visibleProjects.length) % visibleProjects.length
          ];
        setSelectedProjectId(nextProject.id);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedProject, visibleProjects]);

  async function openProject(project) {
    if (!project) return;
    setActiveWorkspaceId(project.workspace_id);
    await loadProjects(project.workspace_id);
    setActiveProjectId(project.id);
    navigate("/function-flow");
  }

  function selectWorkspace(workspaceId) {
    setActiveWorkspaceId(workspaceId);
    setShowAllProjects(false);
    setExpandedWorkspaceId(workspaceId);
    const nextProject = (projectsByWorkspace[workspaceId] || [])[0];
    if (nextProject) {
      setSelectedProjectId(nextProject.id);
    }
  }

  function showAllProjectsView() {
    setShowAllProjects(true);
    setExpandedWorkspaceId("");
    if (allProjects[0]) {
      setSelectedProjectId(allProjects[0].id);
    }
  }

  function showRecentsView() {
    setShowAllProjects(false);
    setExpandedWorkspaceId("");
    if (recentProjects[0]) {
      setSelectedProjectId(recentProjects[0].id);
    }
  }

  const previewDocument =
    (selectedProject && documentCache[selectedProject.id]) || selectedProject?.document || null;
  const previewStats = countProjectStats(previewDocument);
  const previewFlow = buildPreviewFlow(previewDocument);

  return (
    <div className="home-browser">
      <aside className="home-sidebar">
        <div className="home-sidebar-top">
          <div>
            <p className="home-kicker">Workspace Browser</p>
            <h1>Design App</h1>
          </div>

          <div className="panel-actions">
            <button onClick={createWorkspace}>New Workspace</button>
            <button onClick={createProject}>New Project</button>
          </div>
        </div>

        <div className="home-section">
          <div className="home-section-heading">
            <h2>Quick Views</h2>
          </div>

          <button
            className={`browser-row browser-shortcut ${!expandedWorkspaceId && !showAllProjects ? "selected" : ""}`}
            onClick={showRecentsView}
          >
            <span className="browser-row-copy">
              <strong>Recent Projects</strong>
              <small>{recentProjects.length} items</small>
            </span>
          </button>

          <button
            className={`browser-row browser-shortcut ${showAllProjects ? "selected" : ""}`}
            onClick={showAllProjectsView}
          >
            <span className="browser-row-copy">
              <strong>All Projects</strong>
              <small>{allProjects.length} items</small>
            </span>
          </button>
        </div>

        <div className="home-section">
          <div className="home-section-heading">
            <h2>Workspaces</h2>
          </div>

          <div className="workspace-tree">
            {workspaces.map((workspace) => {
              const workspaceProjects = projectsByWorkspace[workspace.id] || [];
              const isExpanded = expandedWorkspaceId === workspace.id && !showAllProjects;

              return (
                <div key={workspace.id} className="workspace-group">
                  <button
                    className={`browser-row workspace-row ${isExpanded ? "selected" : ""}`}
                    onClick={() => selectWorkspace(workspace.id)}
                  >
                    <span className="browser-icon">{folderIconSvg()}</span>
                    <span className="browser-row-copy">
                      <strong>{workspace.name}</strong>
                      <small>{workspaceProjects.length} projects</small>
                    </span>
                  </button>

                  {isExpanded && workspaceProjects.length > 0 && (
                    <div className="workspace-children">
                      {workspaceProjects.map((project) => (
                        <button
                          key={project.id}
                          className={`browser-row project-row ${
                            selectedProject?.id === project.id ? "selected" : ""
                          }`}
                          onClick={() => setSelectedProjectId(project.id)}
                        >
                          <span className="browser-icon file-icon">{projectIconSvg()}</span>
                          <span className="browser-row-copy">
                            <strong>{project.name}</strong>
                            <small>
                              {new Date(
                                project.updated_at || project.created_at || Date.now()
                              ).toLocaleDateString()}
                            </small>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {isLoading && <p className="hint">Loading projects...</p>}
      </aside>

      <section className="home-list-panel">
        <div className="home-section-heading">
          <h2>{showAllProjects ? "All Projects" : expandedWorkspaceId ? "Workspace Projects" : "Recent Projects"}</h2>
        </div>

        <div className="project-browser-list">
          {visibleProjects.map((project) => (
            <button
              key={project.id}
              className={`browser-row project-browser-row ${
                selectedProject?.id === project.id ? "selected" : ""
              }`}
              onClick={() => setSelectedProjectId(project.id)}
            >
              <span className="browser-icon file-icon">{projectIconSvg()}</span>
              <span className="browser-row-copy">
                <strong>{project.name}</strong>
                <small>{workspaceMap[project.workspace_id]?.name || "Unassigned workspace"}</small>
              </span>
            </button>
          ))}
        </div>
      </section>

      <aside className="home-preview">
        {selectedProject ? (
          <>
            <div className="preview-header">
              <div>
                <p className="home-kicker">
                  {workspaceMap[selectedProject.workspace_id]?.name || "Workspace"}
                </p>
                <h2>{selectedProject.name}</h2>
              </div>

              <button onClick={() => openProject(selectedProject)}>Open</button>
            </div>

            <div className="preview-meta">
              <span>{previewStats.nodes} nodes</span>
              <span>{previewStats.edges} wires</span>
              <span>{previewStats.states} states</span>
            </div>

            <div className="preview-canvas">
              {previewDocument?.nodes?.length ? (
                <ReactFlow
                  key={selectedProject.id}
                  nodes={previewFlow.nodes}
                  edges={previewFlow.edges}
                  fitView
                  proOptions={{ hideAttribution: true }}
                  nodesDraggable={false}
                  nodesConnectable={false}
                  elementsSelectable={false}
                  zoomOnScroll={false}
                  zoomOnPinch={false}
                  panOnDrag={false}
                  panOnScroll={false}
                  zoomOnDoubleClick={false}
                >
                  <Background gap={24} />
                </ReactFlow>
              ) : null}
            </div>

            <div className="notes-help">
              <p>Arrow Up and Arrow Down switch the preview selection.</p>
            </div>
          </>
        ) : (
          <div className="home-empty" />
        )}
      </aside>
    </div>
  );
}

export default function App() {
  return (
    <FlowProvider>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/function-flow" element={<FunctionFlowPage />} />
        <Route path="*" element={<Navigate to="/function-flow" replace />} />
      </Routes>
    </FlowProvider>
  );
}
