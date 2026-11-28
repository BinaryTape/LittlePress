import test from "node:test";
import assert from "node:assert/strict";
import { validateGraph } from "../dist/graph/model.js";

const data = { nodes: [{ id: "A", label: "Gateway A" }, { id: "B", label: "Sensor B" }], edges: [{ from: "A", to: "B" }] };

test("graph input preserves complete labels and strips fields the program must not receive", () => {
  const supplied = structuredClone(data);
  supplied.nodes[0].label = '<script>parent.alert("data")</script>';
  supplied.nodes[0].secret = "not for the graph";
  const parsed = validateGraph(supplied);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.graph.nodes[0].label, supplied.nodes[0].label);
  assert.equal("secret" in parsed.graph.nodes[0], false);
  supplied.nodes[0].label = "changed later";
  assert.notEqual(parsed.graph.nodes[0].label, supplied.nodes[0].label);
});

test("ambiguous identities, missing endpoints and excessive graphs are rejected before loading", () => {
  for (const invalid of [
    null,
    { nodes: [], edges: [] },
    { nodes: [...data.nodes, data.nodes[0]], edges: [] },
    { nodes: data.nodes, edges: [{ from: "A", to: "unknown" }] },
    { nodes: data.nodes, edges: [{ from: "A", to: "A" }] },
    { nodes: data.nodes, edges: [data.edges[0], data.edges[0]] },
    { nodes: [{ id: "bad/id", label: "a" }], edges: [] },
    { nodes: [{ id: "A", label: "a".repeat(161) }], edges: [] },
    { nodes: Array.from({ length: 25 }, (_, index) => ({ id: String(index), label: String(index) })), edges: [] },
  ]) assert.equal(typeof validateGraph(invalid).error, "string");
});
