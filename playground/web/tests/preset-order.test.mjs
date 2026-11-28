import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { inPresetOrder, reportPresetOrder, widgetPresetOrder } from "../src/playground/presetOrder.ts";
import { parseChatWidgetPresetCatalog } from "../src/playground/flow/widget/chatWidgetPresetCatalog.ts";

const catalog = async (path) => JSON.parse(await readFile(new URL(`../public/presets/${path}/catalog.json`, import.meta.url), "utf8"));

test("every committed preset is in the display order exactly once, and nothing else is", async () => {
  for (const [path, order] of [["chat-widget", widgetPresetOrder], ["report", reportPresetOrder]]) {
    const ids = (await catalog(path)).scenarios.map((scenario) => scenario.id);
    assert.equal(new Set(order).size, order.length, `${path}: an id is listed twice`);
    assert.deepEqual([...order].sort(), [...ids].sort(), `${path}: the display order and the catalog name different presets`);
  }
});

test("the Widget list follows the display order, not the bake order", async () => {
  const parsed = parseChatWidgetPresetCatalog(await catalog("chat-widget"));
  assert.deepEqual(parsed.scenarios.map((scenario) => scenario.id), [...widgetPresetOrder]);
  assert.equal(parsed.scenarios[0].title, "Several account issues");
  // The two photo comparisons are not side by side among the first rows.
  const ids = parsed.scenarios.map(s => s.id);
  assert.ok(Math.abs(ids.indexOf("hotels-with-photos") - ids.indexOf("headphones-with-photos")) > 1);
});

test("an id missing from the order still shows, after the listed ones and in its own order", () => {
  const items = ["new-b", "b", "new-a", "a"].map((id) => ({ id }));
  assert.deepEqual(inPresetOrder(items, ["a", "b"], (item) => item.id).map((item) => item.id), ["a", "b", "new-b", "new-a"]);
  assert.deepEqual(inPresetOrder([], ["a"], (item) => item.id), []);
});
