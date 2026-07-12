import assert from "node:assert/strict";
import test from "node:test";
import { applyOperations, buildDesignPrompt, documentContext } from "../design/agent.js";

const empty = { nodes: [], edges: [] };

test("the agent can design a diagram from nothing", () => {
  const { document, applied, rejected } = applyOperations(empty, [
    {
      op: "addNode", id: "fn-checkout", nodeType: "functionNode",
      variableName: "order", functionName: "checkout",
      args: [{ name: "cartId", spec: "string" }],
      returns: [{ name: "order", spec: "Order" }],
    },
    { op: "addNode", id: "ext-stripe", nodeType: "externalNode", label: "POST /charges", service: "Stripe" },
    { op: "addNode", id: "db-orders", nodeType: "databaseNode", label: "orders", engine: "PostgreSQL" },
    { op: "addEdge", source: "fn-checkout", target: "ext-stripe", label: "charge card" },
    { op: "addEdge", source: "fn-checkout", target: "db-orders", label: "INSERT order" },
  ]);

  assert.equal(rejected.length, 0);
  assert.equal(applied.length, 5);
  assert.equal(document.nodes.length, 3);
  assert.equal(document.edges.length, 2);

  const fn = document.nodes.find((node) => node.id === "fn-checkout");
  assert.equal(fn.type, "functionNode");
  assert.equal(fn.data.functionName, "checkout");
  assert.equal(fn.data.states[0].args[0].name, "cartId");
  assert.ok(document.selectedStateByNodeId[fn.id], "function nodes get an active state");
  assert.ok(document.nodes.every((node) => node.position), "every node gets a position");
});

test("nested design: a step placed inside a function becomes its inner flow", () => {
  const { document, rejected } = applyOperations(empty, [
    { op: "addNode", id: "fn-outer", nodeType: "functionNode", functionName: "placeOrder" },
    { op: "addNode", id: "fn-inner", nodeType: "functionNode", functionName: "validateCart", parentId: "fn-outer" },
    { op: "addNode", id: "fn-inner2", nodeType: "functionNode", functionName: "reserveStock", parentId: "fn-outer" },
    { op: "addEdge", source: "fn-inner", target: "fn-inner2", label: "cart" },
  ]);

  assert.equal(rejected.length, 0);
  assert.equal(document.nodes.length, 1, "only the outer node is top-level");

  const outer = document.nodes[0];
  assert.equal(outer.data.subflow.nodes.length, 2);
  assert.equal(outer.data.subflow.edges.length, 1, "an edge between two inner nodes lives in the subflow");
  assert.equal(document.edges.length, 0);
  assert.ok(document.expandedNodeIds.includes("fn-outer"), "the envelope opens so the new detail is visible");
});

test("the agent modifies an existing diagram instead of rebuilding it", () => {
  const base = applyOperations(empty, [
    { op: "addNode", id: "fn-a", nodeType: "functionNode", functionName: "checkout" },
    { op: "addNode", id: "db-a", nodeType: "databaseNode", label: "orders" },
    { op: "addEdge", source: "fn-a", target: "db-a", label: "INSERT" },
  ]).document;

  const { document, applied } = applyOperations(base, [
    { op: "addNode", id: "cache-a", nodeType: "databaseNode", label: "orders cache", engine: "Redis" },
    { op: "addEdge", source: "fn-a", target: "cache-a", label: "GET order" },
    { op: "updateNode", id: "fn-a", functionName: "checkoutV2" },
    { op: "removeNode", id: "db-a" },
  ]);

  assert.equal(applied.length, 4);
  assert.ok(document.nodes.find((node) => node.id === "cache-a"));
  assert.equal(document.nodes.find((node) => node.id === "fn-a").data.functionName, "checkoutV2");
  assert.ok(!document.nodes.find((node) => node.id === "db-a"), "the removed node is gone");
  assert.ok(
    document.edges.every((edge) => edge.source !== "db-a" && edge.target !== "db-a"),
    "edges to a removed node are dropped"
  );
});

test("bad model output is rejected instead of corrupting the canvas", () => {
  const base = applyOperations(empty, [
    { op: "addNode", id: "fn-a", nodeType: "functionNode", functionName: "checkout" },
  ]).document;

  const { document, rejected } = applyOperations(base, [
    { op: "addEdge", source: "fn-a", target: "does-not-exist", label: "ghost" },
    { op: "updateNode", id: "nope", label: "x" },
    { op: "removeNode", id: "nope" },
    { op: "addNode", nodeType: "notARealType", label: "weird" },
    { op: "teleport", id: "fn-a" },
  ]);

  assert.equal(rejected.length, 4, "every invalid operation is reported");
  assert.equal(document.edges.length, 0, "no dangling edge is created");
  assert.equal(document.nodes.length, 2, "an unknown node type falls back to a function node");
  assert.equal(document.nodes[1].type, "functionNode");
});

test("clear wipes the canvas so a fresh design can be built", () => {
  const base = applyOperations(empty, [
    { op: "addNode", id: "fn-a", nodeType: "functionNode", functionName: "old" },
  ]).document;

  const { document } = applyOperations(base, [
    { op: "clear" },
    { op: "addNode", id: "fn-new", nodeType: "functionNode", functionName: "brandNew" },
  ]);

  assert.equal(document.nodes.length, 1);
  assert.equal(document.nodes[0].data.functionName, "brandNew");
});

test("the prompt carries the current canvas so the model can reference it", () => {
  const base = applyOperations(empty, [
    { op: "addNode", id: "fn-a", nodeType: "functionNode", variableName: "order", functionName: "checkout" },
    { op: "addNode", id: "inner", nodeType: "databaseNode", label: "orders", parentId: "fn-a" },
  ]).document;

  const context = documentContext(base);
  assert.match(context, /fn-a \[functionNode\] order = checkout\(\)/);
  assert.match(context, /inner \[databaseNode\] orders/);

  const prompt = buildDesignPrompt({ instruction: "add a cache", document: base, grounding: "" });
  assert.match(prompt, /add a cache/);
  assert.match(prompt, /fn-a/);
  assert.match(prompt, /"op": "addNode"/);
});
