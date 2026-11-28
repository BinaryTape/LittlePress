import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { readA2uiSurfaceStateFromMessages } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";

const fixture = JSON.parse(await readFile(
  new URL("../../../../contracts/fixtures/renderer/atlas-editorial.json", import.meta.url), "utf8",
));
const state = readA2uiSurfaceStateFromMessages(fixture.surface.messages);

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (node === null || typeof node !== "object") return [];
  return [node, ...elements(node.props?.children)];
}

function visibleText(node) {
  if (Array.isArray(node)) return node.map(visibleText).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node?.props ? visibleText(node.props.children) : "";
}

function render(id, dataModel = state.dataModel, onAction = () => {}) {
  const component = state.components[id];
  const context = {
    state,
    binding: { dataModel, itemPointer: null },
    layout: "flow",
    ancestors: [],
    onAction,
  };
  return rendererRegistry[component.component](component, context);
}

test("the shared editorial sample renders the five Atlas component names", () => {
  const expected = {
    checklist: "Check for weekend stop closures",
    terms: "Timed transfer",
    insight: "The last ferry still leaves first",
    chapters: "The ferry connection",
    sources: "Night Bus Service Map",
  };
  assert.deepEqual(Object.keys(expected).map(id => state.components[id].component), fixture.components);
  for (const [id, copy] of Object.entries(expected)) {
    assert.ok(visibleText(render(id)).replace(/\s+/g, " ").includes(copy), id);
  }
});

test("editorial buttons send the shared Host actions including chapter row fields", () => {
  for (const item of fixture.expectedActions) {
    const actions = [];
    const button = elements(render(item.componentId, state.dataModel, action => actions.push(action)))
      .find(element => element.type === "button" && visibleText(element).trim() === item.buttonLabel);
    assert.ok(button?.props.onClick, item.buttonLabel);
    assert.equal(Boolean(button.props.disabled), false, item.buttonLabel);
    button.props.onClick();
    assert.equal(actions.length, 1);
    const [action] = actions;
    assert.equal(action.componentId, item.componentId);
    assert.equal(action.name, item.name);
    assert.equal(action.kind, item.kind);
    assert.deepEqual(JSON.parse(JSON.stringify(action.payload)), item.payload);
    assert.deepEqual(action.metadata, item.metadata);
  }
});

test("the Host can advance chapter progress through bindings", () => {
  const live = structuredClone(state.dataModel);
  live.data.player.positionMs = 63_000;
  const rows = elements(render("chapters", live))
    .filter(element => element.props?.className === "lp-row");
  assert.deepEqual(rows.map(row => elements(row).find(e => e.props?.className?.includes("lp-timeline-time")).props.children),
    fixture.expectedTimestamps);
  assert.deepEqual(rows.map(row => elements(row).some(e => e.props?.className === "on")), [true, true, false]);
  const initial = elements(render("chapters")).filter(e => e.props?.className === "lp-row");
  assert.deepEqual(initial.map(row => elements(row).some(e => e.props?.className === "on")), fixture.expectedProgress);
});
