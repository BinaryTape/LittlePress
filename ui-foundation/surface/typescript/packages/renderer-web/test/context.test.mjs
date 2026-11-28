import test from "node:test";
import assert from "node:assert/strict";

import { resolveAction } from "../src/core/context.ts";
import { rendererRegistry } from "../dist/internal/dsh.js";
import { renderChildren } from "../dist/core/registry.js";

const foundationRendererRegistry = rendererRegistry;


test("a repeated list action resolves stable business ids and keeps index non-authoritative", () => {
  const context = {
    state: { surfaceId: "widget.restaurant.test" },
    binding: {
      dataModel: {
        data: {
          restaurant: { id: "rest_ember_27" },
          quote_id: "quote_20260904_dinner",
          items: [
            { title: "18:30", slot_id: "slot_1830" },
            { title: "19:45", slot_id: "slot_1945" },
          ],
        },
      },
      itemPointer: "/data/items/1",
    },
    onAction() {},
    layout: "flow",
    depth: 0,
    ancestors: [],
  };
  const component = { id: "row", component: "LPListRow_Default", itemId: { path: "slot_id" } };
  const action = {
    event: {
      name: "reservation.slot.select",
      context: {
        _littlepress: { risk: "low", handler: "host", invokesModel: false },
        restaurant_id: { path: "/data/restaurant/id" },
        quote_id: { path: "/data/quote_id" },
        slot_id: { path: "slot_id" },
      },
    },
  };

  const resolved = resolveAction(action, component, context);

  assert.equal(resolved?.name, "reservation.slot.select");
  assert.equal(resolved?.surfaceId, "widget.restaurant.test");
  assert.equal(resolved?.itemId, "slot_1945");
  assert.deepEqual(resolved?.payload, {
    restaurant_id: "rest_ember_27",
    quote_id: "quote_20260904_dinner",
    slot_id: "slot_1945",
  });
  assert.deepEqual(resolved?.metadata, { risk: "low", handler: "host", invokesModel: false });
});

test("real repeated controls carry custom template identity through nested children and replace it in inner lists", () => {
  const taps = [];
  const event = (path) => ({ event: { name: "choose", context: { selected: { path } } } });
  const components = {
    root: { id: "root", component: "lp.stack", children: ["outer", "ordinary"] },
    outer: { id: "outer", component: "lp.stack", children: { componentId: "row", path: "/data/groups" } },
    row: { id: "row", component: "lp.stack", itemId: { path: "key" }, children: ["button", "inner", "anonymous"] },
    button: { id: "button", component: "lp.button", label: "Choose group", tapAction: event("key") },
    inner: { id: "inner", component: "lp.stack", children: { componentId: "innerRow", path: "items" } },
    innerRow: { id: "innerRow", component: "lp.list-row", itemId: { path: "sku" }, title: { path: "title" }, tapAction: event("sku") },
    anonymous: { id: "anonymous", component: "lp.stack", children: { componentId: "anonymousRow", path: "anonymous" } },
    anonymousRow: { id: "anonymousRow", component: "lp.list-row", title: { path: "title" }, tapAction: event("title") },
    ordinary: { id: "ordinary", component: "lp.button", label: "Save", tapAction: event("/data/id") },
  };
  const context = {
    state: { surfaceId: "nested", components }, registry: foundationRendererRegistry,
    binding: { dataModel: { data: { id: "root-id", groups: [
      { key: "group-b", items: [{ sku: "sku-z", title: "Z" }, { sku: "sku-a", title: "A" }], anonymous: [{ title: "No ID" }] },
      { key: "group-a", items: [{ sku: "sku-b", title: "B" }], anonymous: [] },
    ] } }, itemPointer: null },
    onAction(action) { taps.push(action); }, layout: "flow", depth: 0, ancestors: [],
  };
  const visit = (component, current) => {
    if (component.tapAction) {
      const control = foundationRendererRegistry[component.component](component, current);
      assert.equal(control.type, "button");
      assert.equal(control.props.type, "button");
      control.props.onClick();
    }
    for (const child of renderChildren(component, current)) visit(components[child.props.componentId], child.props.context);
  };
  visit(components.root, context);
  assert.deepEqual(taps.map((tap) => [tap.itemId, tap.payload.selected]), [
    ["group-b", "group-b"], ["sku-z", "sku-z"], ["sku-a", "sku-a"], [undefined, "No ID"],
    ["group-a", "group-a"], ["sku-b", "sku-b"], [undefined, "root-id"],
  ]);
  assert.ok(taps.every((tap) => Object.keys(tap.payload).join() === "selected"));
});

test("row identity never falls back to an index, pointer, numeric value or blank string", () => {
  for (const itemId of [undefined, { path: "missing" }, { path: "index" }, { path: "blank" }]) {
    const action = resolveAction({ event: { name: "save", context: {} } },
      { id: "row", component: "lp.list-row", itemId },
      { state: { surfaceId: "test" }, binding: { dataModel: { rows: [{ index: 0, blank: " " }] }, itemPointer: "/rows/0" } });
    assert.equal(action.itemId, undefined);
    assert.deepEqual(action.payload, {});
  }
  for (const itemId of [{ path: "missing" }, { path: "index" }, { path: "blank" }]) {
    const action = resolveAction({ event: { name: "save", context: {} } },
      { id: "row", component: "lp.list-row", itemId },
      { state: { surfaceId: "test" }, itemId: "parent-id", binding: {
        dataModel: { rows: [{ index: 0, blank: " " }] }, itemPointer: "/rows/0",
      } });
    assert.equal(action.itemId, undefined, "an explicit invalid identity must not reuse the parent row");
  }
});
