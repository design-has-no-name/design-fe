import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api.js";
import { store } from "../lib/store.js";

// Workspaces are loose folders; projects are the unit of work. Opening a
// project lands on its tabs (canvases and chats).
export default function HomePage() {
  const navigate = useNavigate();
  const [workspaces, setWorkspaces] = useState([]);
  const [projects, setProjects] = useState([]);
  const [backend, setBackend] = useState("");
  const [activeWorkspaceId, setActiveWorkspaceId] = useState("");
  const [launcherPath, setLauncherPath] = useState("");
  const [loading, setLoading] = useState(true);

  function refresh() {
    return Promise.all([
      store.listWorkspaces(),
      store.listProjects(),
      store.backendKind(),
    ]).then(([workspaceRows, projectRows, backendKind]) => {
      setWorkspaces(workspaceRows);
      setProjects(projectRows);
      setBackend(backendKind);
      setLoading(false);
    });
  }

  useEffect(() => {
    refresh();
    api.config().then((config) => {
      if (config?.defaultPath) setLauncherPath(config.defaultPath);
    });
    // Initial load only; later refreshes are user actions.
     
  }, []);

  const visibleProjects = useMemo(
    () =>
      activeWorkspaceId
        ? projects.filter((project) => project.workspace_id === activeWorkspaceId)
        : projects,
    [projects, activeWorkspaceId]
  );

  // The repo the codeflow launcher was pointed at. Always offered — opening the
  // project you already made for it, and still able to start another.
  const launcherProject = projects.find((project) => project.repo_path === launcherPath);

  async function openRepoAsProject(repoPath) {
    const base = repoPath.split("/").filter(Boolean).at(-1) || "New project";
    const existing = projects.filter((project) => project.repo_path === repoPath).length;
    const project = await store.createProject({
      name: existing ? `${base} ${existing + 1}` : base,
      workspace_id: activeWorkspaceId || workspaces[0]?.id || null,
      repo_path: repoPath,
    });
    navigate(`/project/${project.id}`);
  }

  async function createProject() {
    const name = prompt("Project name?");
    if (!name) return;
    const project = await store.createProject({
      name,
      workspace_id: activeWorkspaceId || workspaces[0]?.id || null,
    });
    navigate(`/project/${project.id}`);
  }

  async function createWorkspace() {
    const name = prompt("Workspace name?");
    if (!name) return;
    const workspace = await store.createWorkspace(name);
    setWorkspaces((current) => [...current, workspace]);
    setActiveWorkspaceId(workspace.id);
  }

  async function deleteProject(project) {
    if (!confirm(`Delete “${project.name}” and all of its tabs and chats?`)) return;
    await store.deleteProject(project.id);
    void refresh();
  }

  return (
    <div className="home-v2">
      <aside className="home-sidebar">
        <div className="home-sidebar-top">
          <div>
            <p className="home-kicker">Function Flow</p>
            <h1>Projects</h1>
          </div>
          <div className="panel-actions">
            <button onClick={createWorkspace}>New Workspace</button>
            <button className="active" onClick={createProject}>New Project</button>
          </div>
        </div>

        <div className="home-section">
          <div className="home-section-heading">
            <h2>Workspaces</h2>
          </div>
          <button
            className={`browser-row ${!activeWorkspaceId ? "selected" : ""}`}
            onClick={() => setActiveWorkspaceId("")}
          >
            <span className="browser-row-copy">
              <strong>All projects</strong>
              <small>{projects.length} items</small>
            </span>
          </button>
          {workspaces.map((workspace) => (
            <button
              key={workspace.id}
              className={`browser-row ${activeWorkspaceId === workspace.id ? "selected" : ""}`}
              onClick={() => setActiveWorkspaceId(workspace.id)}
            >
              <span className="browser-row-copy">
                <strong>{workspace.name}</strong>
                <small>
                  {projects.filter((project) => project.workspace_id === workspace.id).length} projects
                </small>
              </span>
            </button>
          ))}
        </div>

        <p className="hint storage-hint">
          Storage: {backend === "supabase" ? "Supabase" : "this browser (local)"}
        </p>
      </aside>

      <main className="home-main">
        {launcherPath && (
          <div className="quick-start">
            <div>
              <strong>
                {launcherProject ? "Open" : "Start with"}{" "}
                {launcherPath.split("/").filter(Boolean).at(-1)}
              </strong>
              <small>{launcherPath}</small>
            </div>
            <div className="panel-actions">
              {launcherProject && (
                <button
                  className="active"
                  onClick={() => navigate(`/project/${launcherProject.id}`)}
                >
                  Open project
                </button>
              )}
              <button
                className={launcherProject ? "" : "active"}
                onClick={() => void openRepoAsProject(launcherPath)}
              >
                {launcherProject ? "New project" : "Create project"}
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <p className="hint">Loading…</p>
        ) : visibleProjects.length === 0 ? (
          <div className="home-empty-state">
            <h2>No projects yet</h2>
            <p className="hint">
              A project points at one local codebase and holds any number of tabs — canvases
              for flow diagrams and chats for questions with diagrams in the answers.
            </p>
            <button className="active" onClick={createProject}>Create your first project</button>
          </div>
        ) : (
          <div className="project-grid">
            {visibleProjects.map((project) => (
              <div key={project.id} className="project-card">
                <button className="project-card-body" onClick={() => navigate(`/project/${project.id}`)}>
                  <strong>{project.name}</strong>
                  {project.repo_path ? (
                    <small className="project-repo">{project.repo_path}</small>
                  ) : (
                    <small className="project-repo unset">no repository set</small>
                  )}
                  <small>
                    updated {new Date(project.updated_at || project.created_at).toLocaleDateString()}
                  </small>
                </button>
                <button
                  className="project-delete"
                  title="Delete project"
                  onClick={() => void deleteProject(project)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
