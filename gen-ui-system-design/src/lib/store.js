// Persistence for workspaces → projects → tabs → messages.
//
// Two interchangeable backends behind one interface:
//   * localStore   — everything in one localStorage key; zero setup.
//   * supabaseStore — the v2 schema in supabase/schema.sql.
// The backend is picked once per session: Supabase when the env vars are set
// AND the v2 `tabs` table exists, otherwise localStorage. Row shapes are
// identical in both (snake_case, matching the SQL schema).

import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

const LOCAL_KEY = "function-flow:db:v2";

const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();

// ----- local backend ---------------------------------------------------------

function readLocal() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_KEY));
    if (parsed && Array.isArray(parsed.projects)) return parsed;
  } catch {
    // fall through to a fresh database
  }
  return {
    workspaces: [{ id: uuid(), name: "My Workspace", created_at: now() }],
    projects: [],
    tabs: [],
    messages: [],
    traces: [],
  };
}

function writeLocal(db) {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(db));
}

function touchProject(db, projectId) {
  const project = db.projects.find((item) => item.id === projectId);
  if (project) project.updated_at = now();
}

const localStore = {
  kind: "local",

  async listWorkspaces() {
    return readLocal().workspaces;
  },
  async createWorkspace(name) {
    const db = readLocal();
    const workspace = { id: uuid(), name, created_at: now() };
    db.workspaces.push(workspace);
    writeLocal(db);
    return workspace;
  },

  async listProjects() {
    return [...readLocal().projects].sort(
      (a, b) => new Date(b.updated_at) - new Date(a.updated_at)
    );
  },
  async createProject({ name, workspace_id = null, repo_path = "" }) {
    const db = readLocal();
    const project = {
      id: uuid(), workspace_id, name, repo_path,
      created_at: now(), updated_at: now(),
    };
    db.projects.push(project);
    writeLocal(db);
    return project;
  },
  async updateProject(id, patch) {
    const db = readLocal();
    const project = db.projects.find((item) => item.id === id);
    if (!project) return null;
    Object.assign(project, patch, { updated_at: now() });
    writeLocal(db);
    return project;
  },
  async deleteProject(id) {
    const db = readLocal();
    const tabIds = new Set(db.tabs.filter((tab) => tab.project_id === id).map((tab) => tab.id));
    db.projects = db.projects.filter((item) => item.id !== id);
    db.tabs = db.tabs.filter((tab) => tab.project_id !== id);
    db.messages = db.messages.filter((message) => !tabIds.has(message.tab_id));
    writeLocal(db);
  },
  async getProject(id) {
    return readLocal().projects.find((item) => item.id === id) || null;
  },

  async listTabs(projectId) {
    return readLocal()
      .tabs.filter((tab) => tab.project_id === projectId)
      .sort((a, b) => a.position - b.position || new Date(a.created_at) - new Date(b.created_at));
  },
  async createTab({ project_id, kind, title, document = null, position = 0 }) {
    const db = readLocal();
    const tab = {
      id: uuid(), project_id, kind, title, position,
      document, created_at: now(), updated_at: now(),
    };
    db.tabs.push(tab);
    touchProject(db, project_id);
    writeLocal(db);
    return tab;
  },
  async updateTab(id, patch) {
    const db = readLocal();
    const tab = db.tabs.find((item) => item.id === id);
    if (!tab) return null;
    Object.assign(tab, patch, { updated_at: now() });
    touchProject(db, tab.project_id);
    writeLocal(db);
    return tab;
  },
  async deleteTab(id) {
    const db = readLocal();
    db.tabs = db.tabs.filter((item) => item.id !== id);
    db.messages = db.messages.filter((message) => message.tab_id !== id);
    writeLocal(db);
  },

  async listMessages(tabId) {
    return readLocal()
      .messages.filter((message) => message.tab_id === tabId)
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  },
  async appendMessage({ tab_id, role, content, diagrams = [] }) {
    const db = readLocal();
    const message = { id: uuid(), tab_id, role, content, diagrams, created_at: now() };
    db.messages.push(message);
    writeLocal(db);
    return message;
  },

  async listTraces(projectId) {
    return (readLocal().traces || [])
      .filter((trace) => trace.project_id === projectId)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .map(({ events, ...summary }) => ({ ...summary, eventCount: events?.length || 0 }));
  },
  async getTrace(id) {
    return (readLocal().traces || []).find((trace) => trace.id === id) || null;
  },
  async createTrace({ project_id, source, label, status = "ok", entry = "", events = [], meta = {} }) {
    const db = readLocal();
    if (!db.traces) db.traces = [];
    const trace = {
      id: uuid(), project_id, source, label, status, entry,
      events, meta, created_at: now(),
    };
    db.traces.push(trace);
    // Keep localStorage bounded: newest 40 traces per project.
    const forProject = db.traces
      .filter((item) => item.project_id === project_id)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    if (forProject.length > 40) {
      const keep = new Set(forProject.slice(0, 40).map((item) => item.id));
      db.traces = db.traces.filter((item) => item.project_id !== project_id || keep.has(item.id));
    }
    writeLocal(db);
    return trace;
  },
  async deleteTrace(id) {
    const db = readLocal();
    db.traces = (db.traces || []).filter((trace) => trace.id !== id);
    writeLocal(db);
  },
};

// ----- supabase backend --------------------------------------------------------

function makeSupabaseStore(client) {
  async function run(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
  }

  return {
    kind: "supabase",

    async listWorkspaces() {
      return run(client.from("workspaces").select("*").order("created_at"));
    },
    async createWorkspace(name) {
      return run(client.from("workspaces").insert({ name }).select().single());
    },

    async listProjects() {
      return run(client.from("projects").select("*").order("updated_at", { ascending: false }));
    },
    async createProject({ name, workspace_id = null, repo_path = "" }) {
      return run(client.from("projects").insert({ name, workspace_id, repo_path }).select().single());
    },
    async updateProject(id, patch) {
      return run(client.from("projects").update({ ...patch, updated_at: now() }).eq("id", id).select().single());
    },
    async deleteProject(id) {
      await run(client.from("projects").delete().eq("id", id).select());
    },
    async getProject(id) {
      return run(client.from("projects").select("*").eq("id", id).maybeSingle());
    },

    async listTabs(projectId) {
      return run(client.from("tabs").select("*").eq("project_id", projectId).order("position").order("created_at"));
    },
    async createTab({ project_id, kind, title, document = null, position = 0 }) {
      return run(client.from("tabs").insert({ project_id, kind, title, document, position }).select().single());
    },
    async updateTab(id, patch) {
      return run(client.from("tabs").update({ ...patch, updated_at: now() }).eq("id", id).select().single());
    },
    async deleteTab(id) {
      await run(client.from("tabs").delete().eq("id", id).select());
    },

    async listMessages(tabId) {
      return run(client.from("messages").select("*").eq("tab_id", tabId).order("created_at"));
    },
    async appendMessage({ tab_id, role, content, diagrams = [] }) {
      return run(client.from("messages").insert({ tab_id, role, content, diagrams }).select().single());
    },

    async listTraces(projectId) {
      const rows = await run(
        client
          .from("traces")
          .select("id, project_id, source, label, status, entry, meta, created_at")
          .eq("project_id", projectId)
          .order("created_at", { ascending: false })
          .limit(60)
      );
      return rows.map((row) => ({ ...row, eventCount: row.meta?.eventCount ?? 0 }));
    },
    async getTrace(id) {
      return run(client.from("traces").select("*").eq("id", id).maybeSingle());
    },
    async createTrace({ project_id, source, label, status = "ok", entry = "", events = [], meta = {} }) {
      return run(
        client
          .from("traces")
          .insert({
            project_id, source, label, status, entry, events,
            meta: { ...meta, eventCount: events.length },
          })
          .select()
          .single()
      );
    },
    async deleteTrace(id) {
      await run(client.from("traces").delete().eq("id", id).select());
    },
  };
}

// ----- backend selection --------------------------------------------------------

let backendPromise = null;

// Probing an unreachable Supabase host costs seconds (DNS + TLS) on every page
// load. Remember a failed probe per URL so later loads start instantly on local
// storage; clearing this key (or changing the URL) makes it probe again.
const PROBE_CACHE_KEY = "function-flow:backend-probe";

function cachedProbeFailed(url) {
  try {
    return localStorage.getItem(PROBE_CACHE_KEY) === url;
  } catch {
    return false;
  }
}

function rememberProbeFailed(url) {
  try {
    localStorage.setItem(PROBE_CACHE_KEY, url);
  } catch {
    // storage unavailable — just probe again next time
  }
}

async function resolveBackend() {
  if (!backendPromise) {
    backendPromise = (async () => {
      if (supabaseUrl && supabaseKey && !cachedProbeFailed(supabaseUrl)) {
        try {
          const client = createClient(supabaseUrl, supabaseKey);
          // Never hold the UI hostage waiting on a host that may not exist.
          const { error } = await Promise.race([
            client.from("tabs").select("id").limit(1),
            new Promise((resolve) =>
              setTimeout(() => resolve({ error: { message: "probe timed out" } }), 1500)
            ),
          ]);
          if (!error) return makeSupabaseStore(client);
          console.warn(
            "[store] Supabase is configured but unreachable or missing the v2 schema (run supabase/schema.sql). Using local storage.",
            error.message
          );
        } catch (error) {
          console.warn("[store] Supabase unreachable; using local storage.", error?.message);
        }
        rememberProbeFailed(supabaseUrl);
      }
      return localStore;
    })();
  }
  return backendPromise;
}

function proxyMethod(name) {
  return async (...args) => {
    const backend = await resolveBackend();
    return backend[name](...args);
  };
}

export const store = {
  backendKind: async () => (await resolveBackend()).kind,
  listWorkspaces: proxyMethod("listWorkspaces"),
  createWorkspace: proxyMethod("createWorkspace"),
  listProjects: proxyMethod("listProjects"),
  createProject: proxyMethod("createProject"),
  updateProject: proxyMethod("updateProject"),
  deleteProject: proxyMethod("deleteProject"),
  getProject: proxyMethod("getProject"),
  listTabs: proxyMethod("listTabs"),
  createTab: proxyMethod("createTab"),
  updateTab: proxyMethod("updateTab"),
  deleteTab: proxyMethod("deleteTab"),
  listMessages: proxyMethod("listMessages"),
  appendMessage: proxyMethod("appendMessage"),
  listTraces: proxyMethod("listTraces"),
  getTrace: proxyMethod("getTrace"),
  createTrace: proxyMethod("createTrace"),
  deleteTrace: proxyMethod("deleteTrace"),
};
