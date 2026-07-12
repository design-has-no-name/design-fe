import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import CanvasView from "../flow/CanvasView.jsx";
import ChatTab from "../chat/ChatTab.jsx";
import { emptyDocument, normalizeDocument } from "../flow/model.js";
import { store } from "../lib/store.js";

const SAVE_DEBOUNCE_MS = 800;

// A project is a set of tabs over one codebase. Each tab is either a canvas
// (a flow document) or a chat (a transcript with mini diagrams). This shell
// owns loading, the tab bar, and persistence; the tabs own their content.
export default function ProjectPage() {
  const { projectId } = useParams();
  const navigate = useNavigate();

  const [project, setProject] = useState(null);
  const [tabs, setTabs] = useState(null); // null = loading
  const [activeTabId, setActiveTabId] = useState("");
  const [documents, setDocuments] = useState({}); // tabId -> live document
  const saveTimers = useRef({});

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const loadedProject = await store.getProject(projectId);
      if (cancelled) return;
      if (!loadedProject) {
        navigate("/", { replace: true });
        return;
      }
      setProject(loadedProject);

      let loadedTabs = await store.listTabs(projectId);
      if (!loadedTabs.length) {
        const canvas = await store.createTab({
          project_id: projectId, kind: "canvas", title: "Flows", position: 0,
        });
        const chat = await store.createTab({
          project_id: projectId, kind: "chat", title: "Chat", position: 1,
        });
        loadedTabs = [canvas, chat];
      }
      if (cancelled) return;
      setTabs(loadedTabs);

      const remembered = localStorage.getItem(`function-flow:active-tab:${projectId}`);
      setActiveTabId(
        loadedTabs.some((tab) => tab.id === remembered) ? remembered : loadedTabs[0].id
      );
    })();
    return () => { cancelled = true; };
  }, [projectId, navigate]);

  useEffect(() => {
    if (activeTabId) {
      localStorage.setItem(`function-flow:active-tab:${projectId}`, activeTabId);
    }
  }, [activeTabId, projectId]);

  // Flush pending saves when the page unmounts.
  // Writes are debounced, so a reload or a closed tab can arrive while an edit
  // is still pending. Flush on unmount AND on pagehide, or the last edits (a
  // fresh scan, a captured run) would silently never be saved.
  const flushSaves = useCallback(() => {
    for (const timer of Object.values(saveTimers.current)) {
      if (timer?.timeout) {
        clearTimeout(timer.timeout);
        timer.flush?.();
      }
    }
  }, []);

  useEffect(() => {
    window.addEventListener("pagehide", flushSaves);
    window.addEventListener("beforeunload", flushSaves);
    return () => {
      window.removeEventListener("pagehide", flushSaves);
      window.removeEventListener("beforeunload", flushSaves);
      flushSaves();
    };
  }, [flushSaves]);

  const scheduleSave = useCallback((tabId, document) => {
    const existing = saveTimers.current[tabId];
    if (existing?.timeout) clearTimeout(existing.timeout);
    const flush = () => {
      delete saveTimers.current[tabId];
      void store.updateTab(tabId, { document });
    };
    saveTimers.current[tabId] = {
      flush,
      timeout: setTimeout(flush, SAVE_DEBOUNCE_MS),
    };
  }, []);

  const documentFor = useCallback(
    (tab) => documents[tab.id] ?? normalizeDocument(tab.document || emptyDocument()),
    [documents]
  );

  const setTabDocument = useCallback(
    (tab) => (updaterOrValue) => {
      setDocuments((current) => {
        const previous = current[tab.id] ?? normalizeDocument(tab.document || emptyDocument());
        const next =
          typeof updaterOrValue === "function" ? updaterOrValue(previous) : updaterOrValue;
        scheduleSave(tab.id, next);
        return { ...current, [tab.id]: next };
      });
    },
    [scheduleSave]
  );

  async function addTab(kind) {
    const title = kind === "canvas" ? `Canvas ${tabs.filter((t) => t.kind === "canvas").length + 1}` : `Chat ${tabs.filter((t) => t.kind === "chat").length + 1}`;
    const tab = await store.createTab({
      project_id: projectId, kind, title, position: tabs.length,
    });
    setTabs((current) => [...current, tab]);
    setActiveTabId(tab.id);
  }

  async function closeTab(tab) {
    if (!confirm(`Close and delete “${tab.title}”? This cannot be undone.`)) return;
    await store.deleteTab(tab.id);
    setTabs((current) => {
      const next = current.filter((item) => item.id !== tab.id);
      if (activeTabId === tab.id) setActiveTabId(next[0]?.id || "");
      return next;
    });
    setDocuments((current) => {
      const next = { ...current };
      delete next[tab.id];
      return next;
    });
  }

  async function renameTab(tab) {
    const title = prompt("Tab name?", tab.title);
    if (!title || title === tab.title) return;
    await store.updateTab(tab.id, { title });
    setTabs((current) => current.map((item) => (item.id === tab.id ? { ...item, title } : item)));
  }

  async function updateProject(patch) {
    const updated = await store.updateProject(projectId, patch);
    if (updated) setProject(updated);
  }

  // A diagram from a chat message becomes a first-class canvas tab.
  async function openDiagramAsTab(diagram) {
    const title = (diagram.name || "Flow").split("·").at(-1).trim().slice(0, 40) || "Flow";
    const document = normalizeDocument(diagram);
    const tab = await store.createTab({
      project_id: projectId, kind: "canvas", title, document, position: tabs.length,
    });
    setTabs((current) => [...current, tab]);
    setDocuments((current) => ({ ...current, [tab.id]: document }));
    setActiveTabId(tab.id);
  }

  function handleRepoDetected(info) {
    if (!project?.repo_path) {
      void updateProject({ repo_path: info.rootPath });
    }
  }

  if (!project || !tabs) {
    return <div className="project-loading">Loading project…</div>;
  }

  const activeTab = tabs.find((tab) => tab.id === activeTabId) || tabs[0];

  return (
    <div className="project-page">
      <header className="project-header">
        <Link to="/" className="project-home-link" title="All projects">⌂</Link>
        <div className="project-title">
          <strong>{project.name}</strong>
          {project.repo_path && <small>{project.repo_path}</small>}
        </div>

        <nav className="tab-bar">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={`tab ${tab.id === activeTab?.id ? "active" : ""} tab-${tab.kind}`}
            >
              <button
                className="tab-label"
                onClick={() => setActiveTabId(tab.id)}
                onDoubleClick={() => void renameTab(tab)}
                title={`${tab.kind === "canvas" ? "Canvas" : "Chat"} · double-click to rename`}
              >
                <span className="tab-icon">{tab.kind === "canvas" ? "▦" : "✳"}</span>
                {tab.title}
              </button>
              {tabs.length > 1 && (
                <button className="tab-close" onClick={() => void closeTab(tab)} title="Close tab">
                  ×
                </button>
              )}
            </div>
          ))}
          <div className="tab-add">
            <button onClick={() => void addTab("canvas")} title="New canvas tab">+ Canvas</button>
            <button onClick={() => void addTab("chat")} title="New chat tab">+ Chat</button>
          </div>
        </nav>
      </header>

      <div className="project-body">
        {activeTab?.kind === "canvas" && (
          <CanvasView
            key={activeTab.id}
            document={documentFor(activeTab)}
            onDocumentChange={setTabDocument(activeTab)}
            defaultScanPath={project.repo_path || ""}
            onRepoDetected={handleRepoDetected}
            exportName={`${project.name} · ${activeTab.title}`}
            projectId={projectId}
          />
        )}
        {activeTab?.kind === "chat" && (
          <ChatTab
            key={activeTab.id}
            tab={activeTab}
            project={project}
            onUpdateProject={updateProject}
            onOpenDiagramAsTab={openDiagramAsTab}
          />
        )}
      </div>
    </div>
  );
}
