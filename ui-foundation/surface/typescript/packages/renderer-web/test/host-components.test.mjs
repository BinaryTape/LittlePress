import assert from "node:assert/strict";
import test from "node:test";

import {
  HostComponentNameError,
  hostComponentRegistry,
  renderComponentFallback,
  withHostComponents,
} from "../dist/core/hostComponents.js";
import { RendererRegistryCollisionError } from "../dist/core/context.js";
import { RenderComponent, UnsupportedComponent } from "../dist/core/registry.js";
import { listUnsupportedComponents, readA2uiSurfaceStateFromMessages } from "../dist/index.js";

// No DOM or test renderer is a dependency of this package, so these tests drive the rendered
// element tree and the boundary's lifecycle methods directly instead of mounting the surface.

const node = {
  id: "offer",
  component: "host:acme.sku-group-buy",
  props: { title: { path: "/sku/title" }, price: 129, joined: { path: "/sku/joined" } },
  actions: {
    "group_buy.join": { event: { name: "group_buy.join", context: { sku_id: { path: "/sku/id" } } } },
    "group_buy.leave": { event: { name: "group_buy.join", context: {} } },
  },
  accessibility: { label: "Tea set group-buy offer" },
  fallback: { strategy: "replace_with_text", text: "Open the app to join this group-buy offer." },
};
const dataModel = { sku: { id: "SKU-1", title: "Tea set", joined: 3 } };

function contextWith(onAction, components = { offer: node }, model = dataModel) {
  return {
    state: { surfaceId: "surface", components, dataModel: model },
    registry: {},
    binding: { dataModel: model, itemPointer: null },
    ancestors: [],
    actionScopes: {},
    depth: 0,
    onAction,
  };
}

/** The boundary element, and the stable view element it wraps. */
function rendered(registry, context = contextWith(() => {})) {
  const boundary = registry["host:acme.sku-group-buy"](node, context);
  return { boundary, view: boundary.props.children };
}

test("a Host renderer receives resolved props, its accessibility label, and matching actions", () => {
  const actions = [];
  const render = () => null;
  const registry = hostComponentRegistry({ "host:acme.sku-group-buy": render });
  const { view } = rendered(registry, contextWith((action) => actions.push(action)));
  const props = view.props.renderProps;

  assert.equal(view.props.render, render);
  assert.deepEqual(props.props, { title: "Tea set", price: 129, joined: 3 });
  assert.deepEqual(Object.keys(props.actions), ["group_buy.join"]);
  assert.equal(props.name, "host:acme.sku-group-buy");
  assert.equal(props.accessibilityLabel, "Tea set group-buy offer");

  props.actions["group_buy.join"]();
  assert.equal(actions.length, 1);
  assert.equal(actions[0].name, "group_buy.join");
  assert.deepEqual(actions[0].payload, { sku_id: "SKU-1" });
  assert.equal(actions[0].component, "host:acme.sku-group-buy");
});

test("an inline renderer map keeps one element type, so React does not remount the Host component", () => {
  const first = rendered(hostComponentRegistry({ "host:acme.sku-group-buy": () => "a" })).view;
  const second = rendered(hostComponentRegistry({ "host:acme.sku-group-buy": () => "b" })).view;

  assert.equal(first.type, second.type);
  assert.notEqual(first.props.render, second.props.render);
  assert.equal(first.type(first.props), "a");
  assert.equal(second.type(second.props), "b");
});

test("a Host renderer that throws shows the fallback, tells onError, and retries when props change", () => {
  const errors = [];
  const registry = hostComponentRegistry(
    { "host:acme.sku-group-buy": () => null },
    (error, info) => errors.push({ error, info }),
  );
  const { boundary } = rendered(registry);
  const Boundary = boundary.type;
  const instance = new Boundary(boundary.props);
  instance.setState = (update) => { instance.state = { ...instance.state, ...update }; };

  assert.equal(instance.render(), boundary.props.children);
  const thrown = new Error("price is not bound yet");
  instance.state = { ...instance.state, ...Boundary.getDerivedStateFromError(thrown) };
  instance.componentDidCatch(thrown, { componentStack: "\n  at SkuCard" });

  const fallback = instance.render();
  assert.equal(fallback.props.className, "lp-body a2ui-fallback-text");
  assert.equal(fallback.props.children, "Open the app to join this group-buy offer.");
  assert.deepEqual(errors, [{
    error: thrown,
    info: { id: "offer", name: "host:acme.sku-group-buy", componentStack: "\n  at SkuCard" },
  }]);

  // The same props again: still the fallback.
  instance.componentDidUpdate(boundary.props);
  assert.equal(instance.state.failed, true);

  // A streamed data-model update changes the resolved props: the renderer gets another try.
  const next = rendered(registry, contextWith(() => {}, { offer: node }, {
    sku: { ...dataModel.sku, joined: 4 },
  })).boundary;
  const previous = instance.props;
  instance.props = next.props;
  instance.componentDidUpdate(previous);
  assert.equal(instance.state.failed, false);
  assert.equal(instance.render(), next.props.children);

  // Streaming ends with the same props: a failed boundary retries.
  const streamingModel = { ...dataModel, runtimeState: { answerState: "streaming" } };
  const streamingBoundary = rendered(registry, contextWith(() => {}, { offer: node }, streamingModel)).boundary;
  const streamingInstance = new Boundary(streamingBoundary.props);
  streamingInstance.setState = (update) => { streamingInstance.state = { ...streamingInstance.state, ...update }; };
  streamingInstance.state = { failed: true };
  assert.equal(streamingBoundary.props.streaming, true);
  const finishedBoundary = rendered(registry, contextWith(() => {})).boundary;
  assert.equal(finishedBoundary.props.streaming, false);
  const prevStreaming = streamingInstance.props;
  streamingInstance.props = finishedBoundary.props;
  streamingInstance.componentDidUpdate(prevStreaming);
  assert.equal(streamingInstance.state.failed, false);

  // A fresh inline renderer map on a parent re-render must NOT reset a failed boundary,
  // or a throwing renderer paired with onHostComponentError setState would loop forever.
  streamingInstance.state = { failed: true };
  const inlineRegistry = withHostComponents({}, { "host:acme.sku-group-buy": () => "inline-copy" }, (error, info) => {
    errors.push({ error, info });
  });
  const inlineBoundary = rendered(inlineRegistry).boundary;
  const prevInline = streamingInstance.props;
  streamingInstance.props = inlineBoundary.props;
  streamingInstance.componentDidUpdate(prevInline);
  assert.equal(streamingInstance.state.failed, true);
  inlineBoundary.props.onError?.(new Error("forwarded"), { id: "offer", name: "host:acme.sku-group-buy" });
  assert.equal(errors.length, 2);
});

test("an unregistered host: node reuses the catalog replace_with_text fallback markup", () => {
  const element = RenderComponent({ componentId: "offer", context: contextWith(() => {}) });

  assert.equal(element.type, "p");
  assert.equal(element.props.className, "lp-body a2ui-fallback-text");
  assert.equal(element.props["data-a2ui-fallback"], "replace_with_text");
  assert.equal(element.props.children, "Open the app to join this group-buy offer.");
  assert.equal(renderComponentFallback({ ...node, fallback: { strategy: "hide" } }), null);
  assert.equal(renderComponentFallback({ ...node, fallback: undefined }), undefined);
});

test("an unregistered non-host node with a fallback still draws the unsupported card", () => {
  const custom = { ...node, id: "custom", component: "AcmeCard_Default" };
  const element = RenderComponent({
    componentId: "custom",
    context: contextWith(() => {}, { custom }),
  });

  assert.equal(element.type, UnsupportedComponent);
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

test("listUnsupportedComponents counts registered Host components as supported", () => {
  const state = readA2uiSurfaceStateFromMessages([{
    version: "v1.0",
    createSurface: { surfaceId: "surface", catalogId: "base", components: [node], dataModel },
  }]);

  assert.deepEqual(listUnsupportedComponents(state), ["host:acme.sku-group-buy"]);
  assert.deepEqual(listUnsupportedComponents(state, { "host:acme.sku-group-buy": undefined }), ["host:acme.sku-group-buy"]);
  assert.deepEqual(listUnsupportedComponents(state, { "host:acme.sku-group-buy": () => null }), []);
});

test("the shared host-component fixture: unsupported until registered, props resolved for the renderer", async () => {
  const { readFile } = await import("node:fs/promises");
  const fixture = JSON.parse(
    await readFile(new URL("../../../../contracts/fixtures/renderer/host-component.json", import.meta.url), "utf8"),
  );
  const state = readA2uiSurfaceStateFromMessages(fixture.artifact.messages);
  const name = fixture.host_component;
  assert.ok(listUnsupportedComponents(state).includes(name));
  assert.ok(!listUnsupportedComponents(state, { [name]: () => null }).includes(name));
  const node = fixture.artifact.messages[0].createSurface.components.find((c) => c.id === fixture.host_node_id);
  assert.equal(node.fallback.text, fixture.fallback_text);
  const context = {
    ...contextWith(() => {}, state.components, state.dataModel),
    state,
  };

  // Registered: the Host renderer receives the props every platform resolves.
  const registry = hostComponentRegistry({ [name]: () => null });
  const renderProps = registry[name](node, context).props.children.props.renderProps;
  assert.deepEqual(renderProps.props, fixture.resolved_props);
  assert.deepEqual(Object.keys(renderProps.actions), ["group_buy.join"]);

  // Unregistered: the surface draws the declared fallback text.
  const element = RenderComponent({ componentId: fixture.host_node_id, context });
  assert.equal(element.props.children, fixture.fallback_text);
});
