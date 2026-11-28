import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { applyMessages, createEmptyA2uiState } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";
import { createActionSession } from "../dist/controls/actionDispatch.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(__dirname, "../../../../contracts/fixtures/renderer/file-list.json");
const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));

function makeContext(state, hostHandler) {
  return {
    state,
    registry: rendererRegistry,
    binding: { dataModel: state.dataModel, itemPointer: null },
    onAction: () => {},
    actionSession: createActionSession(() => hostHandler, () => {}),
    layout: "flow",
    depth: 0,
    ancestors: [],
  };
}

test("file-list rows route openUrl vs openFile and degrade to plain non-clickable rows when Host declines openFile", async () => {
  const state = applyMessages(createEmptyA2uiState(), fixture.messages);
  const urlRow = state.components["fl_r_0"]; // has url -> openUrl
  const fileRow = state.components["fl_r_1"]; // no url -> openFile {id: "f-compiler"}

  // 1. Host does NOT handle openFile: url row is clickable <button>, openFile row is plain <div> with no chevron.
  const withoutHandler = makeContext(state, undefined);
  const urlElNoHost = rendererRegistry["LPListRow_Default"](urlRow, withoutHandler);
  assert.equal(urlElNoHost.type, "button");
  const fileElNoHost = rendererRegistry["LPListRow_Default"](fileRow, withoutHandler);
  assert.equal(fileElNoHost.type, "div");
  assert.equal(fileElNoHost.props.onClick, undefined);

  const decliningHost = {
    canHandle: (action) => action.name !== "openFile",
    execute: () => ({ status: "succeeded" }),
  };
  const fileElDeclined = rendererRegistry["LPListRow_Default"](fileRow, makeContext(state, decliningHost));
  assert.equal(fileElDeclined.type, "div");

  // 2. Host handles openFile & openUrl: both rows render <button> and dispatch expected payloads.
  const dispatched = [];
  const acceptingHost = {
    canHandle: (action) => action.name === "openFile" || action.name === "openUrl",
    execute: (inv) => {
      dispatched.push({ kind: inv.action.kind, name: inv.action.name, payload: inv.action.payload });
      return { status: "succeeded" };
    },
  };
  const withHost = makeContext(state, acceptingHost);
  const urlEl = rendererRegistry["LPListRow_Default"](urlRow, withHost);
  const fileEl = rendererRegistry["LPListRow_Default"](fileRow, withHost);
  assert.equal(urlEl.type, "button");
  assert.equal(fileEl.type, "button");
  assert.equal(urlEl.props.disabled, undefined);
  assert.equal(fileEl.props.disabled, undefined);

  urlEl.props.onClick();
  fileEl.props.onClick();
  await new Promise((r) => setTimeout(r, 0));

  assert.deepEqual(dispatched, [
    { kind: "functionCall", name: "openUrl", payload: { url: "https://example.com/files/architecture-spec.pdf" } },
    { kind: "event", name: "openFile", payload: { id: "f-compiler" } },
  ]);
});

test("file-list rows are disabled and inert during answer streaming", async () => {
  const streamingState = applyMessages(createEmptyA2uiState(), fixture.streamingMessages);
  const dispatched = [];
  const host = {
    canHandle: () => true,
    execute: (inv) => {
      dispatched.push(inv.action.name);
      return { status: "succeeded" };
    },
  };
  const ctx = makeContext(streamingState, host);
  const urlEl = rendererRegistry["LPListRow_Default"](streamingState.components["fl_r_0"], ctx);
  const fileEl = rendererRegistry["LPListRow_Default"](streamingState.components["fl_r_1"], ctx);

  assert.equal(urlEl.type, "button");
  assert.equal(urlEl.props.disabled, undefined);
  assert.equal(urlEl.props["aria-disabled"], true);
  assert.equal(urlEl.props.onClick, undefined);
  assert.equal(fileEl.type, "button");
  assert.equal(fileEl.props.disabled, undefined);
  assert.equal(fileEl.props["aria-disabled"], true);
  assert.equal(fileEl.props.onClick, undefined);
  assert.deepEqual(dispatched, []);
});

test("pending file-list row keeps button focusable (no native disabled) and blocks duplicate dispatch", async () => {
  const state = applyMessages(createEmptyA2uiState(), fixture.messages);
  let resolveAction;
  let calls = 0;
  const pendingHost = {
    canHandle: (action) => action.name === "openFile",
    execute: () => {
      calls += 1;
      return new Promise((resolve) => { resolveAction = resolve; });
    },
  };
  const ctx = makeContext(state, pendingHost);
  const fileRow = state.components["fl_r_1"];
  const before = rendererRegistry["LPListRow_Default"](fileRow, ctx);
  assert.equal(before.type, "button");
  before.props.onClick();
  const pending = rendererRegistry["LPListRow_Default"](fileRow, ctx);
  assert.equal(pending.type, "button");
  assert.equal(pending.props.disabled, undefined);
  assert.equal(pending.props["aria-disabled"], true);
  assert.equal(pending.props["aria-busy"], true);
  assert.equal(pending.props.onClick, undefined);
  assert.equal(calls, 1);
  resolveAction({ status: "succeeded", message: "ok" });
  await new Promise((r) => setTimeout(r, 0));
});
