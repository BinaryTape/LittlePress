import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { readA2uiSurfaceStateFromMessages } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";

const fixture = JSON.parse(await readFile(
  new URL("../../../../contracts/fixtures/renderer/atlas-media.json", import.meta.url), "utf8",
));
const state = readA2uiSurfaceStateFromMessages(fixture.surface.messages);

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (node === null || typeof node !== "object") return [];
  return [node, ...elements(node.props?.children)];
}

function render(id, onAction = () => {}) {
  const component = state.components[id];
  return rendererRegistry[component.component](component, {
    state,
    binding: { dataModel: state.dataModel, itemPointer: null },
    layout: "flow",
    ancestors: [],
    onAction,
  });
}

test("shared media sample preserves image alternatives, figure credits, and gallery captions", () => {
  const ids = ["masthead", "cover", "feature", "gallery"];
  assert.deepEqual(ids.map(id => state.components[id].component), fixture.components);
  const figure = elements(render("feature"));
  assert.equal(figure.find(el => el.props?.media)?.props.media.alt, "Open windows frame a table and the street beyond");
  assert.ok(figure.some(el => el.props?.children === "Photo by Maya Chen"));
  const gallery = elements(render("gallery"));
  assert.deepEqual(gallery.filter(el => el.props?.media).map(el => el.props.media.caption), fixture.galleryCaptions);
  assert.ok(gallery.some(el => el.props?.["aria-label"] === "Three stops in the morning guide"));
});

test("shared header controls send the declared Host event, payload, and metadata", () => {
  for (const entry of fixture.expectedActions) {
    const received = [];
    const control = elements(render(entry.componentId, action => received.push(action)))
      .find(el => el.props?.label === entry.buttonLabel);
    assert.ok(control?.props.onClick, entry.buttonLabel);
    control.props.onClick();
    const [action] = received;
    assert.equal(received.length, 1);
    assert.equal(action.kind, entry.kind);
    assert.equal(action.componentId, entry.componentId);
    assert.equal(action.name, entry.name);
    assert.deepEqual({ ...action.payload }, entry.payload);
    assert.deepEqual(action.metadata, entry.metadata);
  }
});
