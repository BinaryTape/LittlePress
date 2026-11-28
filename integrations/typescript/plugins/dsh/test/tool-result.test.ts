import assert from "node:assert/strict";
import test from "node:test";
import { structuredToolResult } from "../src/tool-result.js";

test("JSON objects and arrays become data with ordinary numbers intact", () => {
  assert.deepEqual(structuredToolResult('\n {"rows":[{"month":"2026-09","sales":120.5,"orders":42}]}\n'), {
    rows: [{ month: "2026-09", sales: 120.5, orders: 42 }],
  });
  assert.deepEqual(structuredToolResult("[1, -2.25, 3e2, 0.000125]"), [1, -2.25, 300, 0.000125]);
});

test("numbers that cannot round-trip keep their exact source text", () => {
  assert.deepEqual(structuredToolResult('{"id":9007199254740993,"safe":9007199254740991,"price":0.1234567890123456789,"zero":-0,"huge":1e400}'), {
    id: "9007199254740993",
    safe: 9007199254740991,
    price: "0.1234567890123456789",
    zero: "-0",
    huge: "1e400",
  });
});

test("text that is not a JSON object or array stays one string", () => {
  for (const text of ["Seattle sunny, 25C.", "42", '"quoted"', "null", "{not json}", "1→{\"a\":1}", "[1, 2"]) {
    assert.equal(structuredToolResult(text), text);
  }
});

test("tool results become one named object that a card can bind by tool name", async () => {
  const { toolMaterials } = await import("../src/presentation.js");
  const source = (name: string, args: string, text: string) => ({ callId: `c-${name}`, name, arguments: args, text });
  assert.deepEqual(toolMaterials([
    source("demo_sales_query", '{"dataset":"east_category_q3"}', '{"rows":[{"gmv":1}]}'),
    source("demo_sales_query", '{"dataset":"east_category_q4"}', '{"rows":[{"gmv":2}]}'),
    source("web_search", "{}", "Seattle sunny"),
  ]), {
    demo_sales_query: { arguments: { dataset: "east_category_q3" }, result: { rows: [{ gmv: 1 }] } },
    demo_sales_query_2: { arguments: { dataset: "east_category_q4" }, result: { rows: [{ gmv: 2 }] } },
    web_search: { result: "Seattle sunny" },
  });
});

test("a tool name that cannot be a binding key is rewritten without colliding", async () => {
  const { toolMaterials } = await import("../src/presentation.js");
  const keys = Object.keys(toolMaterials([
    { callId: "a", name: "123", arguments: "", text: "x" },
    { callId: "b", name: "mcp/db.query", arguments: "not json", text: "y" },
    { callId: "c", name: "tool_123", arguments: "", text: "z" },
  ]));
  assert.deepEqual(keys, ["tool_123", "tool_mcp_db_query", "tool_123_2"]);
});
