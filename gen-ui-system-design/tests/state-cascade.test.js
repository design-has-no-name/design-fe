import assert from "node:assert/strict";
import test from "node:test";
import {
  cascadeStateSelection,
  collectAllEdges,
  ensureChildStates,
} from "../src/flow/model.js";

const state = (id, parentStateKey = null) => ({
  id, name: id, parentStateKey, args: [], returns: [], extraNote: "",
});

function fnNode(id, states, subflow) {
  return {
    id,
    type: "functionNode",
    position: { x: 0, y: 0 },
    data: { variableName: id, functionName: id, states, ...(subflow ? { subflow } : {}) },
  };
}

test("collectAllEdges adds containment edges for folded children", () => {
  const doc = {
    nodes: [fnNode("A", [state("a1")], { nodes: [fnNode("B", [state("b1")])], edges: [] })],
    edges: [],
  };
  const edges = collectAllEdges(doc.nodes, doc.edges);
  assert.ok(edges.some((edge) => edge.source === "A" && edge.target === "B" && edge.__containment));
});

test("state selection cascades through envelopes via containment, two levels deep", () => {
  const doc = {
    nodes: [
      fnNode("A", [state("a1"), state("a2")], {
        nodes: [
          fnNode("B", [state("b1"), state("b-linked", "A:a2")], {
            nodes: [fnNode("C", [state("c1"), state("c-linked", "B:b-linked")])],
            edges: [],
          }),
        ],
        edges: [],
      }),
    ],
    edges: [],
    selectedStateByNodeId: { A: "a1", B: "b1", C: "c1" },
  };

  const next = cascadeStateSelection(doc, "A", "a2");
  assert.equal(next.A, "a2");
  assert.equal(next.B, "b-linked", "the folded child should follow its container's state");
  assert.equal(next.C, "c-linked", "the cascade should keep flowing to the child's own children");
});

test("cascade also follows explicit wires between siblings inside a subflow", () => {
  const doc = {
    nodes: [
      fnNode("A", [state("a1"), state("a2")], {
        nodes: [
          fnNode("B", [state("b1"), state("b2", "A:a2")]),
          fnNode("D", [state("d1"), state("d2", "B:b2")]),
        ],
        edges: [{ id: "e1", source: "B", target: "D" }],
      }),
    ],
    edges: [],
    selectedStateByNodeId: { A: "a1", B: "b1", D: "d1" },
  };

  const next = cascadeStateSelection(doc, "A", "a2");
  assert.equal(next.B, "b2");
  assert.equal(next.D, "d2");
});

test("nodes without a linked state keep their selection", () => {
  const doc = {
    nodes: [
      fnNode("A", [state("a1"), state("a2")], {
        nodes: [fnNode("B", [state("b1")])],
        edges: [],
      }),
    ],
    edges: [],
    selectedStateByNodeId: { A: "a1", B: "b1" },
  };

  const next = cascadeStateSelection(doc, "A", "a2");
  assert.equal(next.B, "b1");
});

test("ensureChildStates stamps linked states on folded descendants", () => {
  const doc = {
    nodes: [
      fnNode("A", [state("a1")], {
        nodes: [
          fnNode("B", [state("b1")], {
            nodes: [fnNode("C", [state("c1")])],
            edges: [],
          }),
        ],
        edges: [],
      }),
    ],
    edges: [],
    selectedStateByNodeId: { A: "a1" },
  };

  const result = ensureChildStates(doc, "A");
  const b = result.nodes[0].data.subflow.nodes[0];
  const c = b.data.subflow.nodes[0];
  assert.ok(b.data.states.some((item) => item.parentStateKey === "A:a1"));
  assert.ok(c.data.states.some((item) => item.parentStateKey === "A:a1"));

  // Idempotent: running it again adds nothing.
  const again = ensureChildStates(result, "A");
  const bAgain = again.nodes[0].data.subflow.nodes[0];
  assert.equal(
    bAgain.data.states.filter((item) => item.parentStateKey === "A:a1").length,
    1
  );
});
