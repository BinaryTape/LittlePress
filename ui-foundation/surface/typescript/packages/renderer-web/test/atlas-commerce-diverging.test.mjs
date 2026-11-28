import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { semanticRendererRegistry } from "../dist/core/components.full.js";
import { readA2uiSurfaceStateFromMessages } from "../dist/index.js";

const fixture = JSON.parse(await readFile(
  new URL("../../../../contracts/fixtures/renderer/atlas-commerce-diverging.json", import.meta.url),
  "utf8",
));

function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  visit(node);
  if (node.props && "children" in node.props) walk(node.props.children, visit);
}

function collectText(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (node && typeof node === "object" && node.props) {
    const parts = [];
    if (typeof node.props.label === "string") parts.push(node.props.label);
    if ("children" in node.props) parts.push(collectText(node.props.children));
    return parts.filter(Boolean).join("\n");
  }
  return "";
}

test("shared diverging bar chart fixture renders and handles fallback on Web", () => {
  const state = readA2uiSurfaceStateFromMessages(fixture.surface.messages);
  assert.ok(state?.surfaceId);
  const emitted = [];
  const context = {
    state,
    registry: semanticRendererRegistry,
    binding: { dataModel: state.dataModel, itemPointer: null },
    onAction(action) { emitted.push(action); },
    layout: "flow",
    depth: 0,
    ancestors: [],
  };

  const renderedById = new Map();
  for (const id of state.components.root.children) {
    const component = state.components[id];
    const renderer = semanticRendererRegistry[component.component];
    assert.ok(renderer, `missing Web renderer for ${component.component}`);
    const tree = renderer(component, context);
    renderedById.set(id, tree);
    // None of the valid cards may fall back to EmptyComponent.
    let sawEmpty = false;
    walk(tree, (el) => {
      if (el.type?.name === "EmptyComponent") sawEmpty = true;
    });
    assert.equal(sawEmpty, false, `unexpected fallback on ${id}`);
  }

  const allText = [...renderedById.values()].map(collectText).join("\n");
  for (const expected of [
    "Weekday Commute Trade-offs",
    "Slower",
    "Faster",
  ]) {
    assert.ok(allText.includes(expected), `expected Web output to contain ${JSON.stringify(expected)}`);
  }

  for (const expected of fixture.expectedActions) {
    const tree = renderedById.get(expected.componentId);
    let button = null;
    walk(tree, (el) => {
      if (el.type?.name === "ActionButton" && el.props?.label === expected.buttonLabel) {
        button = el;
      }
    });
    assert.ok(button, `missing ActionButton(${expected.buttonLabel}) on ${expected.componentId}`);
    assert.equal(typeof button.props.onClick, "function");
    const before = emitted.length;
    button.props.onClick();
    assert.equal(emitted.length, before + 1);
    const actual = emitted.at(-1);
    assert.equal(actual.name, expected.name);
    assert.equal(actual.kind, expected.kind);
    assert.deepEqual(actual.payload, expected.payload);
    assert.deepEqual(actual.metadata, expected.metadata);
  }
});

test("shared missing-content cases fall back on Web", () => {
  const emptyContext = {
    state: { surfaceId: "missing", components: {}, dataModel: {}, rendererHints: {} },
    registry: semanticRendererRegistry,
    binding: { dataModel: {}, itemPointer: null },
    onAction() {},
    layout: "flow",
    depth: 0,
    ancestors: [],
  };
  for (const entry of fixture.missingContentCases) {
    const renderer = semanticRendererRegistry[entry.component];
    assert.ok(renderer, `missing renderer for ${entry.component}`);
    const tree = renderer({ id: entry.id, component: entry.component, ...entry.props }, emptyContext);
    assert.equal(tree?.type?.name, "EmptyComponent", `expected EmptyComponent fallback for ${entry.id}`);
  }
});
