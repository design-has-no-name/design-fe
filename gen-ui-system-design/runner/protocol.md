# Trace protocol

Every language harness emits the same newline-delimited JSON events on the file
descriptor given by `FF_TRACE_FD` (the server spawns harnesses with fd 3). The
user program's own stdout/stderr stay untouched and are captured separately.

Event shapes:

```jsonc
{ "kind": "call",   "seq": 1, "parentSeq": null, "ts": 1720000000000,
  "file": "src/orders.ts", "line": 8, "fn": "placeOrder",
  "args": { "input": { "cartId": "c1" } } }

{ "kind": "return", "of": 1, "result": { "total": 110 }, "durationMs": 3.2 }

{ "kind": "throw",  "of": 1, "error": { "name": "TypeError", "message": "..." } }

{ "kind": "done",   "result": { "total": 110 } }   // the invoked entry finished
{ "kind": "error",  "message": "..." }             // the harness itself failed
```

Rules every harness must follow:

- `file` is relative to the repository root, `line` is the function's
  definition line — the server maps `file:line` onto indexed symbol ids.
- `parentSeq` is the innermost in-flight call when this one started (a best
  effort under concurrency).
- Values are serialized defensively: depth-capped, length-capped, cycle-safe,
  and values under keys matching `/secret|token|passw|api[_-]?key|authorization|credential/i`
  are replaced with `"•••"`. Raw source code never appears in events.
- Only files inside the repository root (excluding dependency directories) are
  instrumented; library frames are invisible.

Adding a language = writing one harness that follows this file. Current
harnesses: `node/harness.mjs` (JS/TS, CJS+ESM), `python/harness.py`.
