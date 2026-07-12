# Flow JSON Spec (gen-ui-system-design)

This document describes the exact JSON format the **Function Flow** canvas accepts.
It is written so you can hand it to an assistant (e.g. Claude) along with a workflow
description and get back a document you can paste straight into the app via
**Paste JSON** (left panel → `Paste JSON`).

The app is built on [React Flow](https://reactflow.dev) (`@xyflow/react`). A "document"
is stored in Supabase as JSONB on `projects.document`, and the same shape is what
Paste JSON / Import / Export use.

---

## 0. Prompt template (copy this)

> You are generating a diagram for the **gen-ui-system-design** Function Flow app.
> Follow `FLOW_JSON_SPEC.md` exactly. Output **only** valid JSON (no markdown, no
> comments, no trailing commas), as a single object of the form
> `{ "name": "...", "document": { ... } }`.
>
> Workflow to diagram: **<describe the workflow / functions / services here>**
>
> Requirements:
> - Use the node types defined in the spec (`functionNode`, `databaseNode`,
>   `externalNode`, `variableNode`, `objectNode`).
> - Model the top-level flow as the main chain of calls left-to-right.
> - When a function has meaningful internal steps, put them in that node's
>   `data.subflow` (nested calls on the same canvas), per the spec's positioning rules.
> - Add the deepest/most interesting function to `expandedNodeIds` so it opens by default.
> - Give every node a sensible `position`. Give every edge a short, real label.
> - Add an `animation.sequence` listing the node ids in firing order so **Play
>   Flow** walks the diagram correctly. Include the inner ids of any expanded
>   envelope right after the envelope id, so the highlight flows inside it (§8b).

---

## 1. Top-level shape

Paste JSON accepts any of these (they are unwrapped automatically):

- `{ "nodes": [...], "edges": [...] }` — a bare document
- `{ "name": "...", "document": { ... } }` — a wrapped document (preferred; `name`
  is used as the project title on Import)
- `{ "document": { ... } }`

The **document** object:

```jsonc
{
  "nodes": [ /* Node[] — see §2 */ ],
  "edges": [ /* Edge[] — see §4 */ ],

  // Optional. Maps a functionNode id -> which of its states is active.
  // Safe to omit; the first state is used as a fallback.
  "selectedStateByNodeId": { "node-id": "state-id" },

  // Optional. Ids of nodes whose subflow should render expanded on load.
  "expandedNodeIds": ["node-id-with-subflow"],

  // Optional. The order nodes light up when the user presses Play Flow.
  // Omit to auto-derive from edges. Full shape in §8b.
  "animation": { "speedMs": 900, "sequence": ["node-id", "another-id"] },

  // Optional. Present on multi-flow codebase scans. Each entry identifies an
  // independently discovered flow and the nodes belonging to its view.
  "flows": [
    { "id": "route-id", "label": "POST /payments", "kind": "HTTP route", "nodeIds": ["node-id"] }
  ],

  // Optional provenance for a generated scan (path, branch, languages, query,
  // truncation status, and whether uncommitted changes were included).
  "scan": { "rootPath": "/repo", "branch": "main", "query": "payment" }
}
```

Notes:
- Missing `edges` / `selectedStateByNodeId` / `expandedNodeIds` / `animation`
  default to `[]` / `{}` / `[]` / auto-derived.
- On load, any `functionNode` without a `states` array is given a default empty state,
  so the doc still renders — but you should always supply states.

---

## 2. Nodes

Every node has this envelope:

```jsonc
{
  "id": "unique-string",        // unique across the WHOLE document, including subflows
  "type": "functionNode",        // one of the 5 types below
  "position": { "x": 0, "y": 0 },// canvas coords (see §5)
  "data": { /* type-specific, see below */ }
}
```

Any node's `data` may also contain a **`subflow`** (see §3) and a free-text **`note`**.

### 2.1 `functionNode` — a function call `var = fn(args) -> returns`

This is the primary node. Renders a header `variableName = functionName()` with **Args**
(left) and **Returns** (right) ports.

```jsonc
{
  "id": "be-intent",
  "type": "functionNode",
  "position": { "x": 400, "y": 120 },
  "data": {
    "variableName": "intent",          // left side of the assignment
    "functionName": "createPaymentIntent",
    "states": [                          // at least one state required
      {
        "id": "st-be-intent",            // unique state id
        "name": "dockporter-be",         // label shown on the node's state pill
        "parentStateKey": null,          // advanced; see §6. Use null normally.
        "args": [
          { "id": "a1", "name": "cartId", "spec": "string", "note": "" },
          { "id": "a2", "name": "userId", "spec": "UUID",   "note": "" }
        ],
        "returns": [
          { "id": "r1", "name": "intent", "spec": "{ reference, url }", "note": "" }
        ],
        "extraNote": "POST /payments/initiate. ..."   // notes for the whole call
      }
    ],
    "subflow": { /* optional, see §3 */ }
  }
}
```

Arg / return entry fields:
| field  | required | meaning |
|--------|----------|---------|
| `id`   | yes      | unique within that arg/return list |
| `name` | yes      | the parameter / return name shown on the port |
| `spec` | no       | type or shape hint (`string`, `User`, `Result[]`, ...) |
| `note` | no       | runtime value / log paste-in (editable in the right panel) |

`states[].extraNote` holds free notes for the function body.

### 2.2 `databaseNode` — a datastore / table

```jsonc
{
  "id": "db-payments",
  "type": "databaseNode",
  "position": { "x": 800, "y": 640 },
  "data": {
    "label": "payments",                 // title (table/store name)
    "engine": "PostgreSQL",              // optional subtitle
    "description": "Source of truth for payment status.", // optional
    "note": ""                            // optional free notes
  }
}
```

### 2.3 `externalNode` — third-party service or cross-service API boundary

```jsonc
{
  "id": "ext-paystack",
  "type": "externalNode",
  "position": { "x": 400, "y": 420 },
  "data": {
    "label": "POST /transaction/initialize", // title (often the endpoint)
    "service": "Paystack",                    // shown as the kicker/badge
    "description": "Hosted checkout; calls back our webhook.", // optional
    "note": ""
  }
}
```

### 2.4 `variableNode` — a value / piece of state flowing between functions

```jsonc
{
  "id": "w-secret",
  "type": "variableNode",
  "position": { "x": 30, "y": 300 },
  "data": {
    "name": "PAYSTACK_SECRET",   // title
    "valueType": "env string",   // shown as the kicker
    "value": "sk_live_••••",     // optional; rendered as a code chip
    "note": ""
  }
}
```

### 2.5 `moduleNode` — an abstraction envelope (group of related functions)

Used by the scanner for folded groups such as "shared helpers", and available for
hand-written docs. Almost always carries a `subflow` with the grouped nodes.

```jsonc
{
  "id": "module-shared-helpers",
  "type": "moduleNode",
  "position": { "x": 80, "y": 720 },
  "data": {
    "label": "shared helpers",              // title
    "description": "3 high fan-in functions", // optional
    "subflow": { "nodes": [ /* ... */ ], "edges": [ /* ... */ ] }
  }
}
```

### 2.6 `objectNode` — an instantiated object / model / DTO

```jsonc
{
  "id": "obj-payment",
  "type": "objectNode",
  "position": { "x": 400, "y": 640 },
  "data": {
    "name": "payment",           // title
    "className": "Payment",      // shown as the kicker
    "fields": [                   // optional key/value list
      { "key": "reference", "value": "dpx_9f2a..." },
      { "key": "status",    "value": "pending → paid" }
    ],
    "note": ""
  }
}
```

---

## 3. Subflows (nested calls on the same canvas)

Any node may carry an inner flow under `data.subflow`. Double-clicking a node that has
a subflow expands it **in place** — the node becomes a container and its inner nodes
render inside it on the same canvas. This is how you show "the calls that happen inside
function B".

```jsonc
"data": {
  "variableName": "...",
  "functionName": "...",
  "states": [ ... ],
  "subflow": {
    "nodes": [ /* Node[] — same envelope as §2, can themselves have subflows */ ],
    "edges": [ /* Edge[] — see §4; connect the inner nodes */ ]
  }
}
```

Rules:
- **Recursive**: subflow nodes may have their own `subflow` (drill in arbitrarily deep).
- **Unique ids**: every node/edge/state id must be unique across the *entire* document,
  not just within its subflow.
- **Positioning is relative to the parent.** Inside a subflow, `position` is measured
  from the parent's top-left corner. Reserve the top for the header:
  - Start inner nodes at **`y` ≥ ~74** (the header occupies ~58px).
  - Use **`x` ≥ ~30**.
  - Space siblings ~300px apart on `x`, ~226px apart on `y` (nodes are ~300×170).
  - The container auto-sizes to fit its children, so just lay them out cleanly.
- To have a subflow **open on load**, add the parent node's id to the document's
  top-level `expandedNodeIds`.
- Edges **between two nodes in the same subflow** belong in that subflow's `edges`.
  Edges between top-level nodes belong in the document's top-level `edges`.

---

## 4. Edges

```jsonc
{
  "id": "e1",                 // unique across the document
  "source": "fe-checkout",    // a node id
  "target": "be-intent",      // a node id
  "type": "step",             // use "step" (orthogonal routing)
  "animated": true,           // animated dashes; true is fine for data flow
  "label": "POST /payments/initiate", // short, real description of the flow
  "data": {                    // optional; generated scans add grounded evidence
    "flow": {
      "arguments": ["orderId", "amount"],
      "result": "payment",
      "evidence": "src/checkout.ts:42 initializePayment(orderId, amount)",
      "confidence": 0.96
    }
  }
}
```

- `source`/`target` must reference existing node ids. Edges pointing at missing nodes
  are dropped on Import.
- Keep labels specific: `"validate token"`, `"publish order.created"`, `"UPDATE status=paid"` —
  not `"HTTP"` or `"data"`.
- Clicking a generated edge shows `data.flow` in the right panel. `arguments` and
  `result` describe what crosses the call boundary; `evidence` points to the exact
  source; `confidence` is a number from 0 to 1.
- Generated scans may **bundle** several calls that cross an envelope boundary into
  one edge: the label becomes `"N calls"` and `data.flow.bundled = { count, calls }`
  lists the underlying calls with their evidence.
- For inner-flow edges, both endpoints must be nodes in the **same** subflow.

---

## 5. Layout conventions

Coordinates are free-form pixels; `x` grows right, `y` grows down. Suggested style:

- **Top-level flow** reads left → right: clients/entry near `x≈40`, then each hop
  +~340px (`380`, `720`, `1080`, ...). Keep the main request path around `y≈120`.
- Put **side concerns** (datastores, emitted objects) on a lower row, `y≈600+`.
- Branches: give parallel paths distinct `y` bands (~`120` request, ~`420` async/callback).
- **Subflow** children: relative coords starting at `x≈30, y≈74`, ~300px apart.

The canvas auto-fits to show all nodes after a paste, and there's a fit-view button in
the bottom-left Controls if you ever need to recenter.

---

## 6. `parentStateKey` (advanced — usually leave `null`)

Independent of subflows. A `functionNode` can hold multiple `states` (variants of the
same call). `parentStateKey` links a child node's state to a specific upstream state via
the string `"<sourceNodeId>:<stateId>"`, so selecting an upstream variant switches linked
downstream variants. For normal diagrams use a single state per node and set
`parentStateKey` to `null`.

---

## 7. Minimal example

```json
{
  "name": "Tiny example",
  "document": {
    "nodes": [
      {
        "id": "fn-a",
        "type": "functionNode",
        "position": { "x": 80, "y": 120 },
        "data": {
          "variableName": "user",
          "functionName": "getUser",
          "states": [
            {
              "id": "st-a",
              "name": "State 1",
              "parentStateKey": null,
              "args": [{ "id": "a1", "name": "userId", "spec": "UUID", "note": "" }],
              "returns": [{ "id": "r1", "name": "user", "spec": "User", "note": "" }],
              "extraNote": ""
            }
          ]
        }
      },
      {
        "id": "db-users",
        "type": "databaseNode",
        "position": { "x": 460, "y": 120 },
        "data": { "label": "users", "engine": "PostgreSQL" }
      }
    ],
    "edges": [
      { "id": "e1", "source": "fn-a", "target": "db-users", "type": "step", "animated": true, "label": "SELECT by id" }
    ]
  }
}
```

## 8. Nested example (function with an inner flow)

```json
{
  "name": "Nested example",
  "document": {
    "expandedNodeIds": ["fn-checkout"],
    "nodes": [
      {
        "id": "fn-checkout",
        "type": "functionNode",
        "position": { "x": 80, "y": 120 },
        "data": {
          "variableName": "order",
          "functionName": "checkout",
          "states": [
            {
              "id": "st-checkout",
              "name": "State 1",
              "parentStateKey": null,
              "args": [{ "id": "a1", "name": "cartId", "spec": "string", "note": "" }],
              "returns": [{ "id": "r1", "name": "order", "spec": "Order", "note": "" }],
              "extraNote": "Double-click to open the inner flow."
            }
          ],
          "subflow": {
            "nodes": [
              {
                "id": "fn-validate",
                "type": "functionNode",
                "position": { "x": 30, "y": 74 },
                "data": {
                  "variableName": "cart",
                  "functionName": "validateCart",
                  "states": [
                    {
                      "id": "st-validate",
                      "name": "State 1",
                      "parentStateKey": null,
                      "args": [{ "id": "a1", "name": "cartId", "spec": "string", "note": "" }],
                      "returns": [{ "id": "r1", "name": "cart", "spec": "Cart", "note": "" }],
                      "extraNote": ""
                    }
                  ]
                }
              },
              {
                "id": "fn-charge",
                "type": "externalNode",
                "position": { "x": 330, "y": 74 },
                "data": { "label": "POST /charge", "service": "Stripe" }
              }
            ],
            "edges": [
              { "id": "se1", "source": "fn-validate", "target": "fn-charge", "type": "step", "animated": true, "label": "amount" }
            ]
          }
        }
      }
    ],
    "edges": []
  }
}
```

---

## 8b. Animation (watch the flow run)

A document may carry a top-level **`animation`** describing the order in which
nodes light up so a viewer can press **Play Flow** (left panel) and watch the
call sequence run end to end. The active node glows amber, already-fired nodes
turn green, and the wire being traversed pulses.

```jsonc
{
  "nodes": [ ... ],
  "edges": [ ... ],
  "animation": {
    "speedMs": 900,                        // optional, ms per step (min 120, default 900)
    "sequence": ["fe-checkout", "be-intent", "ext-paystack", "db-payments"]
  }
}
```

Accepted shapes (all equivalent):
- `"animation": ["id-a", "id-b"]` — a bare array of node ids.
- `"animation": { "sequence": ["id-a", "id-b"], "speedMs": 700 }`
- `"animation": { "steps": [{ "node": "id-a" }, { "node": "id-b" }] }`

Notes:
- Ids reference nodes anywhere in the document (top-level or inside a subflow).
- **`animation` is optional.** With none, the app derives an order automatically
  by walking the edges from the root nodes (those with no incoming edge)
  breadth-first, so **Play Flow** always works. When the walk reaches an
  **expanded** envelope node (one in `expandedNodeIds` with a `subflow`), it
  flows through that node's inner nodes too before continuing — so you watch the
  highlight move *inside* the outer node, not just light up the whole envelope.
- Playback controls: Play/Pause, Prev, Next, Stop (left panel and a floating bar
  on the canvas). The viewport pans to follow the active node.

---

## 9. Validation checklist

- [ ] Single root object: `{ nodes, edges }` or `{ name, document }`.
- [ ] Every `id` (node, edge, state, arg, return) is unique across the whole document.
- [ ] Every node has `id`, `type`, `position`, `data`.
- [ ] Every `functionNode` has `data.states` with at least one state that has `args` and `returns` arrays.
- [ ] Every edge `source`/`target` references a real node id, and same-subflow edges live in that subflow.
- [ ] `expandedNodeIds` only lists nodes that actually have a `subflow`.
- [ ] Subflow child positions use relative coords (`x≈30+`, `y≈74+`).
- [ ] If present, every id in `animation.sequence` references a real node; the
      inner ids of expanded envelopes appear right after their envelope id.
- [ ] Valid JSON: no comments, no trailing commas.

See `payment-flow.json` in this folder for a full, real example.
