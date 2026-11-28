import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { readA2uiSurfaceStateFromMessages, readBindingPointer, readPointer, resolveString } from "../dist/index.js";
import { childContext, resolveAction } from "../dist/core/context.js";

// The same taps are asserted by the Compose renderer (sdk-renderer-compose/src/jvmTest) and the
// SwiftUI decoder (LittlePressSDKTests) from synced copies, so a Host gets the same payload from
// a tap on every platform.
const fixture = JSON.parse(await readFile(
  new URL("../../../../contracts/fixtures/renderer/action-payload.json", import.meta.url),
  "utf8",
));

test("a tapped action on a compiled Widget carries only the partner's fields, and the LittlePress policy separately", () => {
  const state = readA2uiSurfaceStateFromMessages(fixture.bundle.messages);
  assert.ok(state?.surfaceId);
  assert.ok(!JSON.stringify(fixture.bundle).includes("UNUSED_SOURCE_SENTINEL"));
  const root = {
    state,
    binding: { dataModel: state.dataModel, itemPointer: null },
    onAction() {},
    layout: "flow",
    depth: 0,
    ancestors: [],
  };
  const components = Object.values(state.components);
  assert.equal(fixture.taps.length, 3);
  for (const tap of fixture.taps) {
    const component = state.components[tap.componentId];
    let context = root;
    if (tap.itemId !== null) {
      // The row whose itemId binding resolves to the tapped item, the way renderChildren keys it.
      const list = components.find((candidate) => candidate.children?.componentId === component.id);
      const rows = readBindingPointer({ path: list.children.path }, root.binding);
      const count = readPointer(state.dataModel, rows).length;
      context = Array.from({ length: count }, (_, index) => childContext(root, list.id, `${rows}/${index}`))
        .find((row) => resolveString(component.itemId, row.binding) === tap.itemId);
      assert.ok(context, `${tap.componentId}: no row ${tap.itemId}`);
    }
    const resolved = resolveAction(component[tap.actionKey], component, context);
    assert.equal(resolved?.name, tap.action, tap.componentId);
    assert.equal(resolved.itemId ?? null, tap.itemId, tap.componentId);
    assert.deepEqual(resolved.payload, tap.payload, tap.componentId);
    assert.deepEqual(resolved.metadata, tap.metadata, tap.componentId);
    const schema = fixture.actions.find((action) => action.name === tap.action).payload_schema;
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(Object.keys(resolved.payload).sort(), Object.keys(schema.properties).sort(), tap.componentId);
  }
});
