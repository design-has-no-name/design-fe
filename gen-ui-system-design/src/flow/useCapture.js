// Everything about capturing real data on a canvas, in one place:
//
//   run    — invoke one function through the harness and trace it (Mode A)
//   attach — probe a running --inspect process (Mode B): args only, no restart
//   launch — start the app THROUGH the instrumentation (Mode C): args, returns,
//            durations, and per-invocation grouping
//   traces — persist any capture and re-apply it to the canvas later
//
// Whatever the source, captured events land on the diagram the same way: one
// state per node holding the real values, plus the executed order as the
// animation sequence.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api.js";
import { store } from "../lib/store.js";
import { findNodeInTree, patchNodeInTree, uid } from "./model.js";

export function formatValue(value) {
  try {
    const text = JSON.stringify(value, null, 1);
    return text?.length > 900 ? `${text.slice(0, 900)}…` : text ?? "";
  } catch {
    return String(value);
  }
}

// A plausible starting value for an argument, from its inferred type/name.
function argSkeleton(spec = "", name = "") {
  const hint = `${spec} ${name}`.toLowerCase();
  if (/\[\]|array|list/.test(hint)) return [];
  if (/number|int|float|amount|count|qty|price/.test(hint)) return 0;
  if (/bool/.test(hint)) return false;
  if (/\{|object|dict|record|cart|order|input|request|payload|options|props|config|body|event|message/.test(hint)) {
    return {};
  }
  return "";
}

export function useCapture({ document: activeDocument, setDocument, projectId, defaultScanPath }) {
  const repoPath = activeDocument?.scan?.rootPath || defaultScanPath || "";
  const branch = activeDocument?.scan?.branch;

  // run
  const [runArgsByNode, setRunArgsByNode] = useState({});
  const [runBusy, setRunBusy] = useState(false);
  const [lastRun, setLastRun] = useState(null);

  // live (attach | launch)
  const [live, setLive] = useState(null); // { mode, sessionId, status, ... }
  const [liveEvents, setLiveEvents] = useState([]); // chronological, all kinds
  const [liveError, setLiveError] = useState("");
  const sourceRef = useRef(null);
  const liveIdRef = useRef(null);

  // traces
  const [traces, setTraces] = useState([]);

  const refreshTraces = useCallback(async () => {
    if (!projectId) return;
    setTraces(await store.listTraces(projectId));
  }, [projectId]);

  // Load stored traces for this project (an external read, not derived state).
  useEffect(() => {
    let cancelled = false;
    if (!projectId) return undefined;
    store.listTraces(projectId).then((rows) => {
      if (!cancelled) setTraces(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const liveCalls = useMemo(
    () => liveEvents.filter((event) => event.kind === "call"),
    [liveEvents]
  );
  const liveCounts = useMemo(() => {
    const counts = {};
    for (const call of liveCalls) {
      if (call.symbolId) counts[call.symbolId] = (counts[call.symbolId] || 0) + 1;
    }
    return counts;
  }, [liveCalls]);
  const liveGroups = useMemo(
    () => [...new Set(liveCalls.map((call) => call.group).filter(Boolean))],
    [liveCalls]
  );
  const latestLiveId = liveCalls.at(-1)?.symbolId || null;

  // ----- writing a capture onto the canvas ----------------------------------

  const applyEvents = useCallback(
    (events, label) => {
      const outcomeBySeq = new Map();
      for (const event of events) {
        if (event.kind === "return" || event.kind === "throw") outcomeBySeq.set(event.of, event);
      }

      const bySymbol = new Map();
      const order = [];
      for (const event of events) {
        if (event.kind !== "call" || !event.symbolId) continue;
        if (!bySymbol.has(event.symbolId)) {
          bySymbol.set(event.symbolId, { args: event.args, seq: event.seq, count: 0 });
          order.push(event.symbolId);
        }
        bySymbol.get(event.symbolId).count += 1;
      }
      if (!order.length) return false;

      setDocument((doc) => {
        let nodes = doc.nodes || [];
        const selection = { ...(doc.selectedStateByNodeId || {}) };

        for (const [symbolId, info] of bySymbol) {
          const node = findNodeInTree(nodes, symbolId);
          if (!node?.data?.states?.length) continue;
          const outcome = outcomeBySeq.get(info.seq);
          const base = node.data.states[0];
          const argValues = info.args || {};

          const state = {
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
                      : outcome
                        ? formatValue(outcome.result)
                        : "(not captured — attach mode records arguments only)"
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
            data: { ...node.data, states: [...node.data.states, state] },
          });
          selection[symbolId] = state.id;
        }

        return {
          ...doc,
          nodes,
          selectedStateByNodeId: selection,
          animation: { speedMs: 700, sequence: order },
        };
      });
      return true;
    },
    [setDocument]
  );

  const saveTrace = useCallback(
    async ({ source, label, status, entry, events, meta }) => {
      if (!projectId || !events?.length) return;
      await store.createTrace({
        project_id: projectId,
        source,
        label,
        status: status || "ok",
        entry: entry || "",
        events: events.slice(0, 4000),
        meta: meta || {},
      });
      void refreshTraces();
    },
    [projectId, refreshTraces]
  );

  // ----- run ----------------------------------------------------------------

  const runArgsDraft = useCallback(
    (node, state) => {
      if (runArgsByNode[node.id] !== undefined) return runArgsByNode[node.id];
      return JSON.stringify(
        (state?.args || []).map((arg) => argSkeleton(arg.spec, arg.name)),
        null,
        2
      );
    },
    [runArgsByNode]
  );

  const setRunArgs = useCallback((nodeId, text) => {
    setRunArgsByNode((current) => ({ ...current, [nodeId]: text }));
  }, []);

  const runFunction = useCallback(
    async (node, state) => {
      if (!node?.data?.source?.file || runBusy) return;
      if (!repoPath) {
        alert("Scan the codebase first so the repository root is known.");
        return;
      }
      const file = node.data.source.file;
      const fnName = (node.data.functionName || "").split(".").pop();

      let args;
      try {
        args = JSON.parse(runArgsDraft(node, state) || "[]");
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
        const result = await api.run({ path: repoPath, branch, file, fn: fnName, args });
        const label = `run ${new Date().toLocaleTimeString()}`;
        const applied = applyEvents(result.events || [], label);
        setLastRun({ ...result, fn: fnName, applied, label });
        await saveTrace({
          source: "run",
          label,
          status: result.ok ? "ok" : result.timedOut ? "timeout" : "failed",
          entry: `${fnName}() · ${file}`,
          events: result.events || [],
          meta: {
            result: result.done?.result,
            error: result.error,
            stderr: (result.stderr || "").slice(0, 1000),
          },
        });
      } catch (error) {
        setLastRun({ ok: false, fn: fnName, error: error.message, events: [], applied: false });
      } finally {
        setRunBusy(false);
      }
    },
    [applyEvents, branch, repoPath, runArgsDraft, runBusy, saveTrace]
  );

  // ----- live sessions -------------------------------------------------------

  const closeStream = useCallback(() => {
    sourceRef.current?.close();
    sourceRef.current = null;
  }, []);

  const subscribe = useCallback(
    (url) => {
      const source = new EventSource(url);
      sourceRef.current = source;
      source.onmessage = (message) => {
        const event = JSON.parse(message.data);
        if (event.kind === "status") {
          setLive((current) => (current ? { ...current, status: event.status } : current));
          if (["closed", "exited", "stopped"].includes(event.status)) closeStream();
          return;
        }
        if (!["call", "return", "throw"].includes(event.kind)) return;
        setLiveEvents((current) => [...current, event].slice(-800));
      };
      source.onerror = () => {
        setLiveError("The live event stream dropped. Stop and start again if the app is still running.");
      };
    },
    [closeStream]
  );

  const startAttach = useCallback(
    async ({ inspectUrl, symbolIds }) => {
      if (!repoPath) {
        setLiveError("Scan the codebase first so the repository root is known.");
        return;
      }
      if (!symbolIds.length) {
        setLiveError("Load a flow first — the functions on this canvas are what gets probed.");
        return;
      }
      setLiveError("");
      try {
        const session = await api.attachStart({ path: repoPath, branch, inspectUrl, symbolIds });
        liveIdRef.current = session.sessionId;
        setLive({ ...session, mode: "attach" });
        setLiveEvents([]);
        subscribe(api.attachEventsUrl(session.sessionId));
      } catch (error) {
        setLiveError(error.message);
      }
    },
    [branch, repoPath, subscribe]
  );

  const startLaunch = useCallback(
    async ({ entry }) => {
      if (!repoPath) {
        setLiveError("Scan the codebase first so the repository root is known.");
        return;
      }
      if (!entry?.trim()) {
        setLiveError("Enter the entry file to launch (e.g. src/index.ts).");
        return;
      }
      const consentKey = `function-flow:launch-consent:${repoPath}`;
      if (!localStorage.getItem(consentKey)) {
        const accepted = confirm(
          `Launch ${entry} through the tracer?\n\nYour app starts with its real environment — it will connect to real databases and services, exactly as it does normally.\n\nOK launches it and remembers this choice for this project.`
        );
        if (!accepted) return;
        localStorage.setItem(consentKey, "yes");
      }
      setLiveError("");
      try {
        const session = await api.launchStart({ path: repoPath, branch, entry: entry.trim() });
        liveIdRef.current = session.sessionId;
        setLive({ ...session, mode: "launch" });
        setLiveEvents([]);
        subscribe(api.launchEventsUrl(session.sessionId));
      } catch (error) {
        setLiveError(error.message);
      }
    },
    [branch, repoPath, subscribe]
  );

  const stopLive = useCallback(async () => {
    closeStream();
    const id = liveIdRef.current;
    const mode = live?.mode;
    liveIdRef.current = null;
    setLive(null);
    if (!id) return;
    try {
      if (mode === "launch") await api.launchStop(id);
      else await api.attachStop(id);
    } catch {
      // the session may already be gone
    }
  }, [closeStream, live?.mode]);

  // Stop the server-side session when the canvas unmounts, or its probes keep
  // running against an app with no UI attached.
  useEffect(() => {
    const idRef = liveIdRef;
    return () => {
      sourceRef.current?.close();
      const id = idRef.current;
      if (id) {
        if (id.startsWith("launch-")) void api.launchStop(id);
        else void api.attachStop(id);
      }
    };
  }, []);

  const applyLive = useCallback(
    async ({ onlyLastGroup = false } = {}) => {
      let events = liveEvents;
      if (onlyLastGroup) {
        const lastGroup = liveCalls.at(-1)?.group;
        if (lastGroup) events = liveEvents.filter((event) => event.group === lastGroup);
      }
      const label = onlyLastGroup
        ? `request ${new Date().toLocaleTimeString()}`
        : `${live?.mode === "launch" ? "launch" : "attach"} ${new Date().toLocaleTimeString()}`;
      if (!applyEvents(events, label)) {
        setLiveError("None of the captured hits mapped onto nodes on this canvas.");
        return;
      }
      setLastRun({ fn: label, ok: true, applied: true, events, label });
      await saveTrace({
        source: live?.mode === "launch" ? "launch" : "attach",
        label,
        entry: live?.entry || live?.target || "",
        events,
        meta: { calls: events.filter((event) => event.kind === "call").length },
      });
    },
    [applyEvents, live, liveCalls, liveEvents, saveTrace]
  );

  // ----- replaying a stored trace ---------------------------------------------

  const applyTrace = useCallback(
    async (traceId) => {
      const trace = await store.getTrace(traceId);
      if (!trace?.events?.length) return;
      const applied = applyEvents(trace.events, trace.label);
      if (!applied) {
        setLiveError("This trace does not match the flow currently on the canvas.");
        return;
      }
      setLastRun({
        fn: trace.entry || trace.label,
        ok: trace.status === "ok",
        applied: true,
        events: trace.events,
        label: trace.label,
        replayed: true,
      });
    },
    [applyEvents]
  );

  const deleteTrace = useCallback(
    async (traceId) => {
      await store.deleteTrace(traceId);
      void refreshTraces();
    },
    [refreshTraces]
  );

  return {
    // run
    runArgsDraft, setRunArgs, runFunction, runBusy, lastRun,
    // live
    live, liveEvents, liveCalls, liveCounts, liveGroups, latestLiveId, liveError, setLiveError,
    startAttach, startLaunch, stopLive, applyLive,
    // traces
    traces, applyTrace, deleteTrace,
  };
}
