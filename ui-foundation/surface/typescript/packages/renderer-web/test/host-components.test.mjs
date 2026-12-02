import assert from "node:assert/strict";
import test from "node:test";

import {
  HostComponentNameError,
  hostComponentRegistry,
  renderComponentFallback,
  withHostComponents,
} from "../src/core/hostComponents.ts";
import { RendererRegistryCollisionError } from "../src/core/context.ts";

const node = {
  id: "offer",
  component: "host:acme.sku-group-buy",
  props: { title: { path: "/sku/title" }, price: 129, joined: { path: "/sku/joined" } },
  actions: {
    "group_buy.join": { event: { name: "group_buy.join", context: { sku_id: { path: "/sku/id" } } } },
    "group_buy.leave": { event: { name: "group_buy.join", context: {} } },
  },
  fallback: { strategy: "replace_with_text", text: "Open the app to join this group-buy offer." },
};
const dataModel = { sku: { id: "SKU-1", title: "Tea set", joined: 3 } };

function contextWith(onAction) {
  return {
    state: { surfaceId: "surface", components: { offer: node }, dataModel },
    binding: { dataModel, itemPointer: null },
    ancestors: [],
    onAction,
  };
}

/** The boundary wraps one element whose type is the Host renderer and whose props it receives. */
function hostElement(tree) {
  return tree.props.children;
}

test("a Host renderer receives resolved props and only actions whose event matches the key", () => {
  const actions = [];
  const render = () => null;
  const registry = hostComponentRegistry({ "host:acme.sku-group-buy": render });
  const element = hostElement(registry["host:acme.sku-group-buy"](node, contextWith((action) => actions.push(action))));

  assert.equal(element.type, render);
  assert.deepEqual(element.props.props, { title: "Tea set", price: 129, joined: 3 });
  assert.deepEqual(Object.keys(element.props.actions), ["group_buy.join"]);
  assert.equal(element.props.name, "host:acme.sku-group-buy");

  element.props.actions["group_buy.join"]();
  assert.equal(actions.length, 1);
  assert.equal(actions[0].name, "group_buy.join");
  assert.deepEqual(actions[0].payload, { sku_id: "SKU-1" });
  assert.equal(actions[0].component, "host:acme.sku-group-buy");
});

test("Host names stay outside the catalog namespace and never replace a component", () => {
  assert.throws(
    () => hostComponentRegistry({ "lp.text": () => null, "host:acme.ok": () => null }),
    (error) => error instanceof HostComponentNameError && error.componentNames.join() === "lp.text",
  );
  assert.throws(() => hostComponentRegistry({ "host:Acme.card": () => null }), HostComponentNameError);
  const base = { "host:acme.card": () => null };
  assert.throws(
    () => withHostComponents(base, { "host:acme.card": () => null }),
    RendererRegistryCollisionError,
  );
  assert.equal(withHostComponents(base, undefined), base);
});

test("a client without the Host renderer draws the compiled fallback", () => {
  const text = renderComponentFallback(node);
  assert.equal(text.type, "p");
  assert.equal(text.props.children, "Open the app to join this group-buy offer.");
  assert.equal(renderComponentFallback({ ...node, fallback: { strategy: "hide" } }), null);
  assert.equal(renderComponentFallback({ ...node, fallback: undefined }), undefined);
});
