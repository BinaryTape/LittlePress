import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { applyMessages, createEmptyA2uiState, createSurfaceStream } from "../dist/index.js";

// A surface kept current with one snapshot and then updates draws what the whole bundles draw,
// with the shared streaming steps of `answer-streaming.json`; anything late, missing, for another
// surface or invalid leaves the surface as it was. Compose (`SurfaceStreamTest.kt`) and SwiftUI
// (`SurfaceStreamTests.swift`) assert the same cases.
const fixture = JSON.parse(await readFile(
  new URL("../../../../contracts/fixtures/renderer/answer-streaming.json", import.meta.url), "utf8"));
const surfaceId = "surface.answer-streaming";
const create = fixture.create;
const steps = fixture.steps.map((step) => step.message);
const pin = {
  version: "v1.0", schema: "agent_to_renderer",
  schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48", media_type: "application/a2ui+json",
};

function artifact(messages, revision) {
  const created = messages[0].createSurface;
  return { surface_id: created.surfaceId, revision, catalog: { id: created.catalogId }, protocol: pin, messages };
}
function update(base, revision, messages, surface = surfaceId) {
  return { contract_version: "1.0", surface_id: surface, base_revision: base, revision, messages };
}
const dataModel = (path, value) => ({ version: "v1.0", updateDataModel: { surfaceId, path, value } });
function retarget(message, surface) {
  const operation = Object.keys(message).find((key) => key !== "version");
  return { ...message, [operation]: { ...message[operation], surfaceId: surface } };
}

/** The tree as drawn from the root: component, id, props and children, then the data model. */
function describe(state) {
  const visit = (id) => {
    const { children, ...props } = state.components[id];
    return { ...props, children: Array.isArray(children) ? children.map(visit) : children };
  };
  return JSON.stringify([visit(state.rootComponentId), state.dataModel]);
}
const whole = (count) => applyMessages(createEmptyA2uiState(), [create, ...steps.slice(0, count)]);
const answerState = (state) => state.dataModel.runtimeState.answerState;

function streamed(to) {
  const stream = createSurfaceStream();
  stream.snapshot(artifact([create], 0));
  for (let index = 0; index < to; index += 1) stream.update(update(index, index + 1, [steps[index]]));
  assert.equal(stream.getRevision(), to);
  return stream;
}

test("updates draw what the whole bundles draw", () => {
  const stream = createSurfaceStream();
  assert.deepEqual(stream.snapshot(artifact([create], 0)), { status: "applied", revision: 0 });
  steps.forEach((message, index) => {
    assert.deepEqual(stream.update(update(index, index + 1, [message])), { status: "applied", revision: index + 1 }, `step ${index}`);
    assert.equal(describe(stream.getState()), describe(whole(index + 1)), `step ${index}`);
  });
  assert.equal(answerState(stream.getState()), "done");
});

test("a late or repeated update or snapshot changes nothing", () => {
  const stream = streamed(3);
  const shown = describe(stream.getState());
  assert.deepEqual(stream.update(update(2, 3, [steps[2]])), { status: "ignored", revision: 3 });
  assert.deepEqual(stream.update(update(0, 1, [steps[0]])), { status: "ignored", revision: 3 });
  assert.deepEqual(stream.snapshot(artifact([create, ...steps.slice(0, 2)], 2)), { status: "ignored", revision: 3 });
  assert.deepEqual(stream.snapshot(artifact([create, ...steps.slice(0, 3)], 3)), { status: "ignored", revision: 3 });
  assert.equal(describe(stream.getState()), shown);
});

test("a missing update asks for a snapshot and the stream goes on from it", () => {
  const stream = streamed(3);
  assert.deepEqual(stream.update(update(4, 5, [steps[4]])), { status: "needs_snapshot", reason: "base_mismatch" });
  assert.equal(stream.getRevision(), 3);
  assert.deepEqual(stream.snapshot(artifact([create, ...steps.slice(0, 5)], 5)), { status: "applied", revision: 5 });
  assert.deepEqual(stream.update(update(5, 6, [steps[5]])), { status: "applied", revision: 6 });
  assert.equal(describe(stream.getState()), describe(whole(6)));
});

test("an update before a snapshot or for another surface asks for a snapshot", () => {
  const stream = createSurfaceStream();
  assert.deepEqual(stream.update(update(0, 1, [steps[0]])), { status: "needs_snapshot", reason: "no_snapshot" });
  assert.equal(stream.getState(), null);
  stream.snapshot(artifact([create], 0));
  assert.deepEqual(stream.update(update(0, 1, [steps[0]], "surface.other")), { status: "needs_snapshot", reason: "surface_mismatch" });
});

test("an invalid update is refused whole and the surface stays as it was", () => {
  const stream = streamed(2);
  const before = describe(stream.getState());
  let notified = 0;
  stream.subscribe(() => { notified += 1; });
  const invalid = [
    // A surface is only ever created by a snapshot.
    update(2, 3, [create]),
    // A valid first message does not carry an invalid second one.
    update(2, 3, [steps[2], dataModel("runtimeState/answerState", "done")]),
    // A message for another surface inside this surface's update.
    update(2, 3, [retarget(steps[2], "surface.other")]),
    // A write that would leave a gap in an array.
    update(2, 3, [dataModel("/data/items/5", "x")]),
    // Not an update at all.
    { contract_version: "1.0", surface_id: surfaceId, base_revision: 2, revision: 2, messages: [] },
    "not json",
  ];
  for (const input of invalid) {
    assert.deepEqual(stream.update(input), { status: "needs_snapshot", reason: "invalid_update" }, JSON.stringify(input));
  }
  assert.equal(stream.getRevision(), 2);
  // An invalid snapshot does not replace the surface either.
  assert.deepEqual(stream.snapshot("{}"), { status: "needs_snapshot", reason: "invalid_update" });
  assert.equal(describe(stream.getState()), before);
  assert.equal(notified, 0, "nothing refused reaches the page");
});

test("a done answer takes only its Widget's changes", () => {
  const stream = streamed(steps.length);
  const done = steps.length;
  const body = { version: "v1.0", updateComponents: { surfaceId, components: [
    { id: "b1", component: "LPRichText_Default", role: "body", content: [{ text: "Rewritten" }] },
  ] } };
  assert.deepEqual(stream.update(update(done, done + 1, [body])), { status: "needs_snapshot", reason: "invalid_update" });
  assert.deepEqual(stream.update(update(done, done + 1, [dataModel("/runtimeState/answerState", "streaming")])),
    { status: "needs_snapshot", reason: "invalid_update" });
  // The Host's refresh of the Widget's data still lands.
  assert.deepEqual(stream.update(update(done, done + 1, [dataModel("/data/total", "¥800")])), { status: "applied", revision: done + 1 });
  // A newer snapshot cannot do what an update cannot: change the answer itself.
  assert.deepEqual(stream.snapshot(artifact([create, ...steps, body], done + 2)), { status: "needs_snapshot", reason: "invalid_update" });
  // One with only the Widget's data changed is taken.
  assert.deepEqual(stream.snapshot(artifact([create, ...steps, dataModel("/data/total", "¥900")], done + 2)),
    { status: "applied", revision: done + 2 });
  assert.equal(stream.getState().dataModel.data.total, "¥900");
  // Nor can it restyle the answer: the renderer hints are part of what is drawn.
  const dark = { ...create, createSurface: { ...create.createSurface,
    metadata: { extensions: { littlepress: { mode: "dark" } } } } };
  assert.deepEqual(stream.snapshot(artifact([dark, ...steps], done + 3)), { status: "needs_snapshot", reason: "invalid_update" });
});

test("a revision beyond the safe integer range is refused, not rounded", () => {
  const stream = streamed(1);
  const unsafe = Number.MAX_SAFE_INTEGER + 2;
  assert.deepEqual(stream.update(update(1, unsafe, [steps[1]])), { status: "needs_snapshot", reason: "invalid_update" });
  assert.deepEqual(stream.update(JSON.stringify(update(1, 2, [steps[1]])).replace('"revision":2', '"revision":9007199254740993')),
    { status: "needs_snapshot", reason: "invalid_update" });
  assert.deepEqual(stream.snapshot(artifact([create, steps[0]], unsafe)), { status: "needs_snapshot", reason: "invalid_update" });
  assert.equal(stream.getRevision(), 1);
});

test("a done answer's snapshot is compared by what is drawn", () => {
  // While streaming, a block that is no longer drawn stays among the components sent; a fresh
  // snapshot of the same done answer does not carry it, and still counts as unchanged.
  const text = (id, value) => ({ id, component: "LPRichText_Default", role: "body", content: [{ text: value }] });
  const root = (...children) => ({
    id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children,
  });
  const components = (...list) => ({ version: "v1.0", updateComponents: { surfaceId, components: list } });
  const created = (state, data, ...list) => ({ version: "v1.0", createSurface: {
    surfaceId, catalogId: "https://littlepress.ai/catalogs/base", components: list,
    dataModel: { runtimeState: { answerState: state }, ...(data ? { data: { total: data } } : {}) },
  } });
  const stream = createSurfaceStream();
  stream.snapshot(artifact([created("streaming", null, root())], 0));
  assert.deepEqual(stream.update(update(0, 1, [components(root("b1", "tmp"), text("b1", "One"), text("tmp", "Gone soon"))])),
    { status: "applied", revision: 1 });
  assert.deepEqual(stream.update(update(1, 2, [components(root("b1")), dataModel("/runtimeState/answerState", "done")])),
    { status: "applied", revision: 2 });
  assert.deepEqual(stream.snapshot(artifact([created("done", "¥800", root("b1"), text("b1", "One"))], 3)),
    { status: "applied", revision: 3 });
});

test("a snapshot of another surface replaces the one shown", () => {
  const stream = streamed(steps.length);
  const other = { ...create, createSurface: { ...create.createSurface, surfaceId: "surface.next" } };
  assert.deepEqual(stream.snapshot(artifact([other], 0)), { status: "applied", revision: 0 });
  assert.equal(stream.getState().surfaceId, "surface.next");
});

test("JSON text is read like the object, and each applied revision notifies once", () => {
  const stream = createSurfaceStream();
  let notified = 0;
  const unsubscribe = stream.subscribe(() => { notified += 1; });
  assert.deepEqual(stream.snapshot(JSON.stringify(artifact([create], 0))), { status: "applied", revision: 0 });
  assert.deepEqual(stream.update(JSON.stringify(update(0, 1, [steps[0]]))), { status: "applied", revision: 1 });
  stream.update(update(0, 1, [steps[0]]));
  assert.equal(notified, 2, "an ignored update does not notify");
  unsubscribe();
  stream.update(update(1, 2, [steps[1]]));
  assert.equal(notified, 2);
});
