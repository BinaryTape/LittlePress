import test from "node:test";
import assert from "node:assert/strict";

import { chartRowText } from "../src/core/chartRows.ts";

test("a multi-series row names every numeric field instead of showing a blank", () => {
  assert.equal(chartRowText({ month: "2026-04", web: 1820, app: 910 }), "2026-04: web=1820, app=910");
  assert.equal(chartRowText({ label: "Q1", revenue: 12.5, cost: -3 }), "Q1: revenue=12.5, cost=-3");
});

test("the documented single-series row keeps reading as label: value", () => {
  assert.equal(chartRowText({ label: "Mar", value: 72 }), "Mar: 72");
  assert.equal(chartRowText({ name: "Storage", value: 7239 }), "Storage: 7239");
  // A renamed single field is still named, because the renderer never sees label-path.
  assert.equal(chartRowText({ label: "Mar", visits: 72 }), "Mar: visits=72");
});

test("text values and label-less rows survive unchanged", () => {
  assert.equal(chartRowText({ label: "Spend", value: "S$286" }), "Spend: S$286");
  assert.equal(chartRowText({ title: "Outage reported", detail: "20:41", state: "done" }), "Outage reported");
  assert.equal(chartRowText({ value: 42 }), "42");
  assert.equal(chartRowText({}), "");
});

test("only finite JSON numbers count as series values", () => {
  assert.equal(chartRowText({ label: "Flag", value: true }), "Flag");
  assert.equal(chartRowText({ label: "Gap", value: null, web: 5 }), "Gap: web=5");
});
