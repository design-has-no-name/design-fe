# Function Flow

Function Flow turns a local codebase into source-grounded, **abstracted** flow diagrams
you can drill into — and a chat that answers questions about the code with text plus
mini diagrams scoped to exactly what you asked.

## Structure

- A **workspace** is a loose folder of projects.
- A **project** points at one local codebase and holds any number of **tabs**.
- A tab is either a **canvas** (an editable flow diagram) or a **chat** (a full-screen
  conversation about the repo; answers can carry diagrams, and any diagram can be
  promoted to its own canvas tab).

## Fastest way to use it

```bash
npm install
npm run codeflow -- /absolute/path/to/your/codebase
```

This starts the local scanner + UI and opens the home page, which offers a one-click
project for the launched codebase. Inside the project:

1. **Canvas tab → Scan Codebase → Analyze repository**, then ask for a flow in plain
   language (`show me the payment flow`) or pick discovered entrypoints.
2. **Chat tab** — ask anything: `what does this repo do?`, `how does checkout reach
   the database?`, `what happens inside handleIncoming?`. Replies include a grounded
   diagram you can unfold in place or open as a canvas tab.

## Abstraction

Large flows are not rendered as flat node soup. The scanner keeps only the **trunk**
(the main call path) at the top level; everything else folds into its caller's
envelope (double-click a ⊕ node to open it in place). High fan-in helpers collapse
into one "shared helpers" module, and calls that cross envelope boundaries bundle
into single counted wires (click one to see the underlying calls and evidence).
Nothing is dropped — only folded. Naming a function in your scan query or chat
message opens its envelope automatically.

The left panel's **Abstraction** controls step the whole canvas between levels
(collapse all / open top level / open everything). Small flows (≤ 8 functions)
stay flat.

## What gets analyzed

- Semantic AST analysis: JavaScript, TypeScript, and Python.
- Best-effort structural analysis: Go, Java, C#, Ruby, and PHP.
- Entrypoints: HTTP routes plus likely handlers, jobs, commands, consumers, and root functions.
- Data evidence: parameter names/types, inferred returns, call arguments, assignment results,
  database calls, external calls, environment-variable names, and exact source locations.
- Git: current working tree (including uncommitted changes) or any already-fetched local/remote
  branch. Other branches are scanned in a temporary detached worktree.

The scanner ignores dependencies, build output, test folders, migrations, virtual environments,
secret-like files, symlinks, and overly large files. It reads environment-variable names but never
their values. Default limits can be changed with:

```bash
CODEBASE_SCAN_MAX_FILES=1200
CODEBASE_SCAN_MAX_FILE_BYTES=400000
CODEBASE_FLOW_MAX_NODES=80
CODEBASE_TRUNK_MAX_HOPS=8      # max top-level nodes per flow
CODEBASE_FLAT_MAX_SYMBOLS=8    # flows this small skip abstraction
```

## Designing with AI

The canvas is not only a viewer. **✎ Design with AI** (bottom of the canvas) opens a
prompt bar that *creates and edits the diagram itself*:

- *"Design a checkout flow with Stripe and an orders table"* — builds it from nothing.
- *"Add a Redis cache in front of the cart lookup, and retry the Stripe charge"* —
  edits what is already there, keeping existing nodes and their ids.

The model returns **operations** (add/update/remove nodes and edges, nest a step
inside a function's inner flow), never a raw document, and every operation is
validated server-side before it touches the canvas — unknown ids, dangling edges
and bogus node types are rejected rather than trusted (`design/agent.js`). Results
are ordinary canvas nodes: draggable, editable, expandable, exportable. Each apply
is a single **Undo**. Tick *"use names from the scanned codebase"* to have the
design borrow real function names from your repo.

Requires `GEMINI_API_KEY`; everything else in the app works without it.

## Capturing real data

Static analysis shows what *can* happen; three capture modes overlay what *did*.
Whatever the source, captured values land the same way: one new state per node
holding the real args/returns, plus the executed order as a playable animation —
and every capture is saved as a **trace** you can replay onto the canvas later.

**Run with tracing** — select a function node, fill the args editor (JSON array),
**▶ Run with tracing**. The function executes in a child process with the
project's real environment (explicit consent, remembered per project, hard
timeout). Works with JS/TS (ESM *and* CJS, `.ts` imports, tsconfig `paths`
aliases) and Python (auto-detects the project's `.venv`). Even functions a module
never exports can be invoked.

**Launch & record** — the richest mode. Give it your app's entry file and it starts
your app *through* the instrumentation, then streams everything: arguments,
**return values**, durations, and a **group id per request**, so you can write just
the last request onto the canvas.

**Attach to running** — zero setup: start your app with `node --inspect` and attach.
Every function on the canvas gets a debugger probe (no code modified, no restart);
nodes pulse with hit badges as real traffic flows. Records arguments (expanded a
couple of levels deep), but not return values — use launch mode when you need those.

In every mode values are depth/size-capped, cycle-safe, and keys matching secret
patterns (`token`, `apiKey`, `password`, …) are redacted before leaving the capture
process. The trace protocol (`runner/protocol.md`) is language-neutral — Go
(`go build -overlay`) and a generic DAP adapter are the planned next adapters.

## Chat and the LLM tier

The chat always works offline: intent detection, diagrams, and answers come from the
local repository index (`POST /api/chat`). If `GEMINI_API_KEY` is set in `.env`, Gemini
rewrites the prose using a compact symbol digest (names, signatures, file:line — never
raw source). Without a key, the deterministic answer ships as-is.

## Storage

The app runs fully on browser localStorage by default. To store workspaces, projects,
tabs, and chats in Supabase instead:

1. Create a fresh Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql)
   in its SQL editor.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.

The app probes for the v2 schema on startup and switches automatically; if the schema
is missing it falls back to local storage with a console warning.

## Development

```bash
npm run server   # scanner + chat API on :4000
npm run dev      # UI on :5173
npm run dev:full # both
```

Checks:

```bash
npm test         # scanner + chat unit tests
npm run test:e2e # Playwright: project → scan → evidence, and chat → diagram → tab
npm run lint
npm run build
```

The scanner binds to `127.0.0.1` by default and accepts browser requests only from localhost.
Set `HOST` or `CODEBASE_ALLOWED_ORIGINS` deliberately if remote development is required.

Import, export, paste, nested subflows, module envelopes, bundled wires, and animation
use the format documented in [`FLOW_JSON_SPEC.md`](./FLOW_JSON_SPEC.md).
