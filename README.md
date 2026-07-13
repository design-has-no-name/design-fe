# Function Flow

**Point it at a codebase. Get a diagram that is actually true — then watch real data flow through it.**

Function Flow reads a local repository, builds a source-grounded map of how its code
actually calls itself, and draws it as a diagram you can drill into. Every node and
every wire is backed by a real line of source (`file:line`), not by a model's
imagination.

Three things make it more than a pretty picture:

1. **It abstracts.** A real repo would draw 30–80 nodes of unreadable spaghetti, so
   only the main call path stays visible; the rest folds into envelopes you open on
   demand. Nothing is hidden — just folded.
2. **It captures real data.** Static analysis shows what *can* happen. Run a
   function, attach to your live app, or launch it through the tracer, and the
   **actual arguments and return values** get painted onto the diagram — then
   replayed as an animation of the path that really ran.
3. **It designs.** A prompt bar lets an AI *create and edit* the diagram — not by
   inventing a picture, but by issuing validated operations against a real, editable
   document.

There is also a chat tab: ask *"what happens inside `handleIncoming`?"* and get a
grounded answer with a diagram scoped to exactly that.

---

## Quick start

```bash
cd gen-ui-system-design
npm install
npm run codeflow -- /absolute/path/to/your/repo
```

That starts the local scanner + UI and opens the browser. Create the project from the
card on the home page, then **Scan Codebase → Analyze repository**.

Everything works offline. `GEMINI_API_KEY` in `.env` is optional — it upgrades the
chat's prose and powers the design agent; without it the chat still answers from the
local index. No source code ever leaves your machine.

App-level docs (what gets analysed, scan limits, storage, development) live in
[`gen-ui-system-design/README.md`](./gen-ui-system-design/README.md). The document
format is in [`FLOW_JSON_SPEC.md`](./gen-ui-system-design/FLOW_JSON_SPEC.md).

---

# How it got here

The rest of this file is the project's history: every branch, what landed in it, and
*why* the direction changed.

## The arc in one paragraph

The tool started as **"AI draws a system diagram from a prompt"** — pretty, but
invented. It then swung to the opposite extreme: **"a human hand-maintains a diagram
and pastes real values into it"** — grounded, but all the work was manual. The fix
was to make **the machine read the code** (a local AST scanner that indexes a repo
and draws source-grounded flows). That worked, and immediately produced the next
problem: a real repo drew 30–80 nodes of unreadable spaghetti, so the tool learned
**abstraction** (fold detail into envelopes) and **conversation** (ask a question,
get a scoped diagram). With the picture finally readable, the missing piece was
truth: static analysis shows what *can* happen, so the tool learned to **capture what
actually happened** (run a function, attach to a live process, or launch the app
through instrumentation) and paint the real values back onto the diagram. Finally it
came full circle to where it began — **AI generating diagrams** — but this time the
AI edits a real, validated, editable document instead of inventing a picture.

> **generate → ground → scale → observe → design (safely).**

---

## Branch by branch

| # | Branch | The move | Outcome |
|---|--------|----------|---------|
| 1 | `main` | Scaffold | — |
| 2 | `experiment/gen-ui` | AI invents a system diagram from a prompt | Plausible ≠ true |
| 3 | `experiment/state-based` | A human hand-grounds a diagram with real values | Grounded, but doesn't scale |
| 4 | `feature/local-codebase-scanner` | **The machine reads the code** (AST scanner) | True — but unreadable |
| 5 | `feature/flow-abstraction` | **Abstraction** + tabs + repo chat | 34 nodes → 8 |
| 6 | `feature/live-data-capture` | **Capture what actually ran** (3 modes) | Static *and* runtime truth |
| 7 | `feature/ai-design-agent` | **AI edits the real document** | The loop closes |

---

### 1. `main` — `1fd5cf2` *Initial commit*

Bare Vite + React scaffold.

---

### 2. `experiment/gen-ui` — `dce02f9` *Add early gen-ui system design prototype*

**The idea:** type a prompt, get a cloud-architecture diagram.

- `POST /api/generate-flow` calling **Gemini**.
- A single `system` node type; the model chooses `kind` (client, edge, cloud,
  container, service, database, cache, queue, worker, storage, external,
  observability, security), plus `kicker`, `icon`, `zone`.
- Heavy server-side normalisation (`inferKind` / `inferIcon` / `inferZone`) to force
  the model's output into a renderable shape.

**Proved:** the LLM produces plausible architecture diagrams.
**Exposed:** *plausible is not true.* Nothing tied the boxes to any real system.

---

### 3. `experiment/state-based` — `affff09` *experimenting with grounded workflow*

**The pivot:** stop inventing, start recording reality — by hand.

- The **`functionNode`**: `variable = functionName()` with **Args** (left) and
  **Returns** (right) ports.
- **States**: a node holds several variants of the same call, each with its own
  args/returns/notes. `parentStateKey` links a child's state to a specific upstream
  state, so selecting a variant upstream switches linked variants downstream — the
  **state tree**.
- **Notes everywhere**, explicitly for *"paste your real runtime logs here"*.
- **Supabase**: `workspaces` → `projects`.

**Proved:** grounded flows with real values beat invented ones.
**Exposed:** a human had to type all of it. It didn't scale past a toy diagram.
*(Foreshadowing: those "paste real values here" notes are exactly where the runtime
capture engine would later write — automatically.)*

---

### 4. `feature/local-codebase-scanner`

*(The branch points at `affff09` — its work was never committed here. It lived in the
working tree and was carried forward and committed in `20b959e`.)*

**The pivot:** let the machine read the code. This is where it stopped being a drawing
tool and became a code tool.

- **`scanner/index.js`** — a local static analyser. Semantic AST analysis for **JS/TS**
  (Babel) and **Python**; structural best-effort for Go, Java, C#, Ruby, PHP. Extracts
  symbols, params/returns, imports, **resolved call edges**, database ops, external
  calls and env-var references — each with **`file:line` evidence** and a
  **confidence** score. Discovers entrypoints (HTTP routes, handlers, jobs). Git-aware
  (working tree, or any branch via a temp worktree). Reads env-var *names*, never
  values.
- **`bin/codeflow.js`** — one-command launcher.
- **Richer canvas** — database / external / variable / object nodes; **subflows** (a
  node can contain an inner flow); **Play Flow** animation.
- **`FLOW_JSON_SPEC.md`** — the document format, written so a human *or an LLM* can
  produce a valid diagram.

**Proved:** every node and wire is backed by a line of source.
**Exposed:** *the readability crisis.* ~34 flat nodes with edges everywhere. The
subflow mechanism existed but **nothing used it** — the scanner emitted a flat
document.

---

### 5. `feature/flow-abstraction` — `20b959e`

**The pivot:** make it readable, and make it conversational. Plus a structural rebuild
of the front end.

**Abstraction (the core fix).** `buildFlowDocument` now emits *hierarchy*:

- **Trunk + envelopes** — only the main call path stays top-level; everything a trunk
  function calls folds into its `data.subflow`, recursively (double-click a ⊕ node to
  open it).
- **Utility demotion** — high fan-in helpers (loggers, validators) collapse into one
  **"shared helpers"** module instead of being hubs with 15 edges each.
- **Bundled edges** — calls crossing an envelope boundary merge into one counted wire
  (`"4 calls"`); click it to see the real calls and their evidence.
- **Instruction-driven** — naming a folded function in the scan query or a chat message
  opens its envelope on load.
- Small flows (≤ 8 functions) stay flat. Abstraction only when it helps.
- **Result on a real repo: 34 flat nodes → 8 top-level**, nothing lost.

**Tabs.** Workspace = loose folder. **Project** = one codebase + any number of **tabs**;
a tab is a **canvas** or a **chat**. The 3,400-line `App.jsx` exploded into
`src/pages/`, `src/flow/`, `src/chat/`, `src/lib/`.

**Repo chat.** A full-screen chat that answers with **diagrams inside the messages**
(mini canvases you can unfold, or promote to a canvas tab). The deterministic tier
works offline; with a key, Gemini **plans** the reply — it writes the answer *and
chooses what to diagram* — but the **scanner builds** the diagram, so the model cannot
invent nodes.

**Storage.** Local-first (`localStorage`), auto-switching to a Supabase v2 schema when
present.

**State tree, revisited.** The cascade became **scope-aware**: containment counts as
parenthood, so switching a trunk node's state flips its folded children's linked
states, arbitrarily deep.

---

### 6. `feature/live-data-capture`

**The pivot:** static analysis says what *can* happen. Now capture what *did*.

**`e8a3004` — Runs and live attach**

- **`runner/protocol.md`** — a deliberately **language-neutral** trace protocol (NDJSON
  events on a dedicated fd), so adding a language means writing one harness, not
  touching the app.
- **Run with tracing (Mode A)** — pick a function, fill an args editor, run it in a
  child process with the project's real environment (explicit consent, timeout). The
  Node/TS harness injects probes **on load** via `module.registerHooks` + Babel — no
  files touched on disk. The Python harness uses `sys.settrace`.
- **Live attach (Mode B)** — start your app with `node --inspect` and attach.
  `runner/attach.mjs` speaks raw **CDP**, plants probes at every function on the
  canvas, captures arguments, and resumes immediately (the app is never paused). Nodes
  **pulse** as real traffic flows; streamed over SSE.
- **The payoff:** captured values become **a new state per node** holding the real
  args/returns (feeding the state tree from branch 3 — automatically), and the executed
  order becomes the **animation**.
- **Safety:** values are depth/size-capped, cycle-safe, and secret-looking keys
  (`token`, `apiKey`, `password`…) are **redacted before leaving the capture process**.

**`f8a773a` — Launch mode + hardening**

- **Launch & record (Mode C)** — start the app's *own* entry **through** the
  instrumentation. Richer than attach: **return values, durations, and a per-request
  `group` id** (via `async_hooks`, so grouping survives `await`). "Write last request"
  puts exactly one invocation on the canvas.
- **Trace persistence** — every capture is saved and replayable onto a canvas.
- **Real-world support** — CommonJS, tsconfig `paths` aliases, invoking functions a
  module **never exports**, Python `.venv` auto-detection.
- **A real bug the new tests caught:** debounced saves were never flushed on unload, so
  a scan or a captured run made just before a reload was **silently lost forever**. Now
  flushed on `pagehide` / `beforeunload`.

**`36b3959` — Secret hygiene.** Repo-root `.gitignore`; `.env.example` reduced to
placeholders (it had been carrying a real Supabase URL and anon key — never committed,
but a landmine). Full history scanned for key material: clean.

**`8f6e623` — Canvas layout fix.** The side panels were `height: 100vh`, a leftover from
when the canvas *was* the whole page; inside the project shell that pushed the canvas
~49px past the bottom of the viewport.

**`b7c5508` — Home page fixes.** The "Start with \<repo\>" card no longer disappears once
a project exists (now *Open project* + *New project*), and a dead Supabase URL no longer
stalls every page load (**1.6s cold, 40ms warm**, was 3–5s every time).

**`bf1b3c7` — Moved the AI design agent to its own branch.** It had been built here by
mistake. All capture work stays; verified clean without it (20 unit, 7 e2e).

---

### 7. `feature/ai-design-agent` — `34bc98b`

Branches **off** `feature/live-data-capture`.

**The pivot:** the loop closes. The canvas becomes a design *surface* — but unlike
branch 2, the AI now edits a **real, validated, editable document**.

- **✎ Design with AI** prompt bar on the canvas.
- The model returns **validated operations** (`addNode`, `addEdge`, `updateNode`,
  `removeNode`, `removeEdge`, `clear`, plus `parentId` to nest a step *inside* a
  function's inner flow) — **never a raw document**. So it can *edit* a large diagram
  without re-emitting and corrupting it.
- Every operation is validated server-side: unknown ids, dangling edges and bogus node
  types are **rejected, not trusted**. A bad model response can add nothing worse than
  nothing.
- Results are ordinary canvas nodes: draggable, editable, runnable, exportable. Each
  apply is one **Undo**. Optionally grounded in the scanned codebase's real names.

**Verified live against Gemini:** *"design a checkout flow…"* produced a properly
**abstracted** diagram (steps nested inside `checkout`); then *"add a Redis cache in
front of the cart lookup and retry the Stripe charge"* **edited it in place** — kept the
original node ids, renamed `chargeCard → chargeCardWithRetry`, added the cache node.
5 operations, 0 rejected.

---

## Where things stand today

### Branches

| Branch | What's in it | State |
|---|---|---|
| `main` | Scaffold + this README | Not yet merged with any feature work |
| `experiment/gen-ui` | LLM system-design prototype | Superseded |
| `experiment/state-based` | Function nodes, state tree, Supabase | Superseded |
| `feature/local-codebase-scanner` | *(work carried into `flow-abstraction`)* | Superseded |
| `feature/flow-abstraction` | Abstraction, tabs, repo chat, local-first store | Pushed |
| `feature/live-data-capture` | Runtime capture (run / attach / launch) + traces | **Pushed** — 20 unit, 7 e2e |
| `feature/ai-design-agent` | The design agent, on top of capture | **Pushed** — 26 unit, 10 e2e |
| `backup/pre-design-split` | Safety snapshot taken before splitting the two above | Deletable once happy |

### The three capture modes

| Mode | Setup needed | Captures | Restarts your app? |
|---|---|---|---|
| **Run with tracing** | Pick a function, give it args | Args, returns, durations | No — runs in a child process |
| **Launch & record** | Give it your entry file | Args, returns, durations, **per-request groups** | Yes — it starts the app |
| **Attach to running** | `node --inspect` | **Args only** (no returns yet) | No — attaches to the live process |

### Architecture map

| Path | What it does |
|---|---|
| `bin/codeflow.js` | One-command launcher (scanner + UI + browser) |
| `server.js` | The HTTP API — see the endpoint table below |
| `scanner/index.js` | AST index, call graph, entrypoints, **abstraction**, chat, trace→symbol mapping |
| `scanner/python_analyzer.py` | Python semantic analysis |
| `design/agent.js` | Design operations: prompt, validation, apply *(design branch only)* |
| `runner/protocol.md` | The language-neutral trace protocol — **add a language = add a harness** |
| `runner/node/*.mjs` | Node/TS instrumentation: `probes`, `instrument`, `harness` (run), `launch` |
| `runner/python/harness.py` | Python tracing harness |
| `runner/attach.mjs` | Raw CDP client for live attach (no dependencies) |
| `runner/launch.mjs` | Launch session manager |
| `src/pages/` | `HomePage`, `ProjectPage` — projects → tabs (canvas \| chat) |
| `src/flow/` | `CanvasView`, `model`, `nodes`, `useCapture`, `DesignBar`, `CanvasContext` |
| `src/chat/` | `ChatTab`, `MiniFlow` (diagrams inside chat messages) |
| `src/lib/` | `store` (local-first, auto-switches to Supabase), `api` client |
| `supabase/schema.sql` | `workspaces → projects → tabs → messages → traces` |
| `FLOW_JSON_SPEC.md` | The document format |

### API endpoints

| Endpoint | Purpose |
|---|---|
| `/api/codebase/{config,inspect,discover,scan}` | Index a repo, list flows, build a grounded diagram |
| `/api/chat` | Grounded Q&A — Gemini plans the reply, the scanner builds the diagram |
| `/api/design` | Generative canvas editing via validated operations *(design branch)* |
| `/api/run` | Mode A — run one function, traced |
| `/api/attach/*` | Mode B — CDP live attach (SSE stream) |
| `/api/launch/*` | Mode C — launch the app through instrumentation (SSE stream) |

---

## Known limitations (honest list)

- **Live attach captures arguments, not return values** (it needs exit probes) — use
  launch mode when returns matter.
- **Attach mode can't group concurrent requests** reliably; launch mode can.
- **Runs execute real code** with the real `.env` — side effects happen. By design, with
  consent, but don't do it casually on a payments repo.
- **Only JS/TS + Python** have runtime harnesses. Go (`go build -overlay`) and a generic
  **DAP** adapter (C/C++, Java…) are designed but not built.
- **No framework adapters yet** — Django/Rails/Spring routes aren't recognised as
  entrypoints the way Express routes are, so a Django monolith shows function-named
  flows instead of URL-named ones.
- **Supabase is still unmigrated** — `schema.sql` is written and auto-detected, but the
  app runs on `localStorage`.
- **Bundled dev servers** (webpack `eval-source-map`) won't line up with attach probes;
  line-preserving setups (tsx/esbuild) do.

---

## Improvement backlog

*From a multi-angle automated review of the whole diff. Several angles completed before
hitting a session limit and the verification pass never ran — treat these as **leads,
not confirmed defects**.*

### Correctness

| Where | Lead |
|---|---|
| `runner/attach.mjs` | Arg capture filters CDP locals by param **name**, but the scanner stores destructured params as the whole pattern (`"{ cartId, userId }"`) — so **destructured handlers likely capture no args at all**. Highest-value fix. |
| `runner/attach.mjs` | `ws.onclose` never rejects in-flight CDP promises → `/api/attach/start` can hang forever if the inspector drops mid-handshake. |
| SSE (both streams) | Reconnect replays the **entire backlog** and the client appends blindly → a transient drop **duplicates every captured event**. |
| `runner/launch.mjs` | Runner path built from `new URL(...).pathname` without decoding → breaks on install paths containing a space. |
| `server.js`, `runner/launch.mjs` | Trace buffers concatenate raw Buffers onto a string; a multi-byte character split across chunks corrupts the JSON line. |
| `runner/python/harness.py` | `os.write`'s return value is ignored → a partial write can truncate a large trace line. |
| `design/agent.js` | `removeEdge` only searches root edges, so an edge inside a subflow can never be removed. |
| `scanner/index.js` | Generic-language call scanning has an off-by-one on line indexing; computed member calls (`router[method](…)`) are misread as literal names. |
| `src/chat/ChatTab.jsx` | The `busy` re-entry guard reads stale state → a double-Enter can fire two chat requests. |

### Efficiency

| Where | Lead |
|---|---|
| `server.js` (launch SSE) | `mapTraceEvents` runs **per unmapped event**, re-running git subprocesses + a full file walk on a cache miss. Build the symbol index **once per session**. |
| `scanner/index.js` | `analyzeCodebase` re-walks and re-hashes the whole tree on **every** request even when the graph is cached (the cache key *is* the fingerprint). |
| `src/lib/store.js` | `localStorage` parses the **entire DB** (up to 40 traces × 4,000 events) on every call. Trace events belong in separate keys / IndexedDB. |
| `src/flow/CanvasView.jsx` | Every node object is rebuilt on every SSE event → a full ReactFlow reconciliation per event. Coalesce events per animation frame. |
| `runner/attach.mjs` | Breakpoints are planted **sequentially** (60 round-trips ≈ 1s of attach latency). |

### Cleanup

- `design/agent.js` re-implements the subflow tree-walkers already in `src/flow/model.js`
  (~90 duplicated lines), plus a second id generator.
- The **secret-redaction regex is copied into three runners** — a security list that must
  not be allowed to drift.
- SSE setup and NDJSON framing are each duplicated in 2–4 places.

---

## What's next (recommended order)

1. Fix the **destructured-args bug** in attach — it silently guts Mode B on the most
   common handler shape.
2. **Dedupe the secret regex** into one module — the one duplication with a security
   consequence.
3. Build the **symbol index once per launch session** (kills the per-event git storm).
4. **Migrate to the new Supabase project** — `schema.sql` is ready and waiting.
5. Then breadth: **framework adapters** (Django/Rails routes as entrypoints), the **Go
   adapter**, and the **generic DAP harness** for everything else.
