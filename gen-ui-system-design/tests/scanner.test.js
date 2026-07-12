import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  chatRepository,
  discoverRepositoryFlows,
  executeChatAction,
  scanRepository,
} from "../scanner/index.js";

const directory = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(directory, "fixtures", name);

// The document is a tree: nodes fold detail into data.subflow envelopes.
function collectNodes(nodes, out = []) {
  for (const node of nodes || []) {
    out.push(node);
    collectNodes(node.data?.subflow?.nodes, out);
  }
  return out;
}

function collectEdges(nodes, out = []) {
  for (const node of nodes || []) {
    out.push(...(node.data?.subflow?.edges || []));
    collectEdges(node.data?.subflow?.nodes, out);
  }
  return out;
}

test("TypeScript analysis discovers a route and resolves calls with data evidence", () => {
  const root = fixture("typescript-payment");
  const discovery = discoverRepositoryFlows({ inputPath: root, query: "payment" });
  const route = discovery.flows.find((flow) => flow.label === "POST /payments");

  assert.ok(route, "the HTTP route should be a discovered flow");
  assert.ok(route.nodeCount >= 2, "the route should reach the payment function");
  assert.equal(discovery.errors.length, 0);

  const result = scanRepository({ inputPath: root, flowIds: [route.id], query: "payment" });
  const allNodes = collectNodes(result.document.nodes);
  const labels = allNodes.map((node) => node.data.functionName || node.data.label);
  assert.ok(labels.includes("checkout"));
  assert.ok(labels.includes("initializePayment"));
  assert.ok(allNodes.some((node) => node.type === "databaseNode"));
  assert.ok(allNodes.some((node) => node.type === "externalNode"));

  const allEdges = [...result.document.edges, ...collectEdges(result.document.nodes)];
  const target = allNodes.find((node) => node.data.functionName === "initializePayment");
  const call = allEdges.find((edge) => edge.target === target.id && edge.data?.flow?.result === "payment");
  assert.ok(call, "the checkout → initializePayment call should carry grounded evidence");
  assert.deepEqual(call.data.flow.arguments, ["request.body.orderId", "request.body.amount"]);
  assert.match(call.data.flow.evidence, /server\.ts/);
});

test("Python analysis resolves an imported FastAPI handler call", () => {
  const root = fixture("python-payment");
  const discovery = discoverRepositoryFlows({ inputPath: root, query: "payment" });
  const route = discovery.flows.find((flow) => flow.label === "POST /payments");

  assert.ok(route);
  assert.ok(route.nodeCount >= 2);

  const result = scanRepository({ inputPath: root, flowIds: [route.id] });
  const allNodes = collectNodes(result.document.nodes);
  const labels = allNodes.map((node) => node.data.functionName || node.data.label);
  assert.ok(labels.includes("checkout"));
  assert.ok(labels.includes("create_payment"));
  assert.ok(allNodes.some((node) => node.type === "databaseNode"));
  assert.ok(allNodes.some((node) => node.type === "externalNode"));
});

test("multiple selected entrypoints are combined into one document with flow metadata", () => {
  const root = fixture("typescript-payment");
  const discovery = discoverRepositoryFlows({ inputPath: root });
  const selected = discovery.flows.slice(0, 2).map((flow) => flow.id);
  const result = scanRepository({ inputPath: root, flowIds: selected });

  assert.equal(result.document.flows.length, selected.length);
  assert.ok(result.document.nodes.length > 0);
  assert.ok(result.summary, "the payload should carry an abstraction summary");
});

test("large flows are abstracted: trunk at top level, detail folded into envelopes", () => {
  const root = fixture("typescript-orders");
  const discovery = discoverRepositoryFlows({ inputPath: root, query: "order" });
  const route = discovery.flows.find((flow) => flow.label === "POST /orders");
  assert.ok(route, "the orders route should be discovered");

  const result = scanRepository({ inputPath: root, flowIds: [route.id], query: "order" });
  const allNodes = collectNodes(result.document.nodes);
  const functionNames = allNodes
    .filter((node) => node.type === "functionNode")
    .map((node) => node.data.functionName);

  // Nothing dropped: every reachable function still exists somewhere in the tree.
  for (const name of ["createOrder", "placeOrder", "validateCart", "reserveStock", "capturePayment", "notifyCustomer", "log"]) {
    assert.ok(functionNames.some((label) => label.includes(name)), `${name} should exist in the document`);
  }

  // Abstraction: fewer top-level nodes than total functions, detail in subflows.
  const topLevelFunctions = result.document.nodes.filter((node) => node.type === "functionNode");
  assert.ok(
    topLevelFunctions.length < functionNames.length,
    `top level (${topLevelFunctions.length}) should be smaller than the full set (${functionNames.length})`
  );
  assert.ok(allNodes.some((node) => node.data?.subflow?.nodes?.length), "some node should carry a folded subflow");

  // High fan-in helper (log) is grouped into the shared helpers envelope.
  const helpers = result.document.nodes.find((node) => node.type === "moduleNode");
  assert.ok(helpers, "the shared helpers envelope should exist");
  assert.ok(
    collectNodes(helpers.data.subflow.nodes).some((node) => node.data.functionName?.includes("log")),
    "log should live inside the helpers envelope"
  );

  // Calls that cross envelope boundaries are bundled with a count.
  const bundled = result.document.edges.find((edge) => edge.data?.flow?.bundled);
  assert.ok(bundled, "cross-envelope calls should bundle into one counted edge");
  assert.match(bundled.label, /\d+ calls/);
});

test("chat answers a focus question with a grounded diagram", () => {
  const root = fixture("typescript-orders");
  const reply = chatRepository({ inputPath: root, question: "what happens inside placeOrder?" });

  assert.equal(reply.intent, "focus");
  assert.match(reply.answer, /placeOrder/);
  assert.ok(reply.payload?.document?.nodes?.length, "a diagram should be attached");
  assert.ok(reply.context.includes("placeOrder"), "the model context should mention the focused symbol");
});

test("a model-chosen chat action builds the requested diagram, with envelopes opened", () => {
  const root = fixture("typescript-orders");

  // kind=focus scopes the diagram to one function's internals.
  const focused = executeChatAction({
    inputPath: root,
    action: { kind: "focus", focusSymbol: "validateCart" },
  });
  assert.ok(focused?.document?.nodes?.length);
  assert.match(focused.name, /validateCart/);

  // kind=flow with explicit ids from the catalog.
  const discovery = discoverRepositoryFlows({ inputPath: root, query: "order" });
  const route = discovery.flows.find((flow) => flow.label === "POST /orders");
  const flowDoc = executeChatAction({
    inputPath: root,
    action: { kind: "flow", flowIds: [route.id], open: ["reserveStock"] },
  });
  assert.ok(flowDoc?.document?.nodes?.length);
  assert.ok(
    flowDoc.document.expandedNodeIds.length > 0,
    "naming a folded function in `open` should expand its envelope chain"
  );

  // Unknown targets return null instead of a wrong diagram.
  const missing = executeChatAction({
    inputPath: root,
    action: { kind: "focus", focusSymbol: "definitelyNotAFunction" },
  });
  assert.equal(missing, null);
});

test("chat falls back to an overview when the question is broad", () => {
  const root = fixture("typescript-payment");
  const reply = chatRepository({ inputPath: root, question: "what does this repo do?" });

  assert.ok(["overview", "flow"].includes(reply.intent));
  assert.match(reply.answer, /functions/);
  assert.ok(Array.isArray(reply.matches));
});
