// What a field shows and a form submits when a `setValue` button and the user both write the
// same path: the most recent write wins. `A2uiSurface` keeps input drafts and local overrides
// separately and combines them with the functions tested here (src/controls/localWrites.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { readA2uiSurfaceStateFromMessages } from "../src/index.ts";
import { resolveAction } from "../src/core/context.ts";
import { resolveBoolean } from "../src/core/binding.ts";
import { readPointer } from "../src/core/pointer.ts";
import { createInputDraft, reconcileInputDrafts } from "../src/controls/inputDrafts.ts";
import { applyLocalOverrides, draftsAfterLocalWrite, overridesAfterEdit, pathsOverlap } from "../src/controls/localWrites.ts";

const surface = readA2uiSurfaceStateFromMessages([{ version: "v1.0", createSurface: {
  surfaceId: "answer.guest", catalogId: "https://littlepress.ai/catalogs/base",
  components: [
    { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false,
      children: ["prefill", "toggle", "details", "form"] },
    { id: "prefill", component: "LPButton_Default", label: "Use my name", intent: "ghost",
      tapAction: { functionCall: { call: "setValue", args: { path: "/data/guest", value: "Grace" } } } },
    { id: "toggle", component: "LPButton_Default", label: "Details", intent: "ghost",
      tapAction: { functionCall: { call: "toggleLocalFlag", args: { path: "/data/showDetails" } } } },
    { id: "details", component: "LPText_Default", role: "body", text: "Details", visible: { path: "/data/showDetails" } },
    { id: "form", component: "LPForm_Default", children: ["guest"], submitLabel: "Book", disabled: false,
      submitAction: { event: { name: "book_table", context: { guest: { path: "/data/guest" } } } } },
    { id: "guest", component: "LPInputField_Default", fieldId: "guest", value: { path: "/data/guest" }, valuePath: "/data/guest",
      inputType: "text", validation: "none", required: false, label: "Guest", disabled: false },
  ],
  dataModel: { data: { guest: "", showDetails: false }, runtimeState: { answerState: "done" } },
} }]);

/** The surface's local writes, applied as `A2uiSurface` applies them. */
function session() {
  let drafts = {};
  let overrides = {};
  const model = () => applyLocalOverrides(reconcileInputDrafts(surface, drafts).dataModel, overrides);
  return {
    model,
    setValue(path, value) {
      overrides = { ...overrides, [path]: value };
      drafts = draftsAfterLocalWrite(drafts, path);
    },
    toggle(path) {
      overrides = { ...overrides, [path]: !(readPointer(model(), path) === true) };
      drafts = draftsAfterLocalWrite(drafts, path);
    },
    type(value) {
      const change = { surfaceId: "answer.guest", componentId: "guest", component: "LPInputField_Default", fieldId: "guest",
        path: "/data/guest", value, valid: true, errorCode: null };
      const draft = createInputDraft(surface, change);
      assert.ok(draft, "the field takes the edit");
      overrides = overridesAfterEdit(overrides, change.path);
      drafts = { ...drafts, [draft.key]: draft };
    },
    shown: () => readPointer(model(), "/data/guest"),
    submitted() {
      const form = surface.components.form;
      const context = { state: surface, binding: { dataModel: model(), itemPointer: null }, ancestors: [], onAction() {} };
      return resolveAction(form.submitAction, form, context).payload.guest;
    },
    detailsVisible: () => resolveBoolean(surface.components.details.visible, { dataModel: model(), itemPointer: null }) !== false,
  };
}

test("a user edit after a setValue replaces it, in the field and in what the form submits", () => {
  const writes = session();
  writes.setValue("/data/guest", "Grace");
  assert.equal(writes.shown(), "Grace");
  assert.equal(writes.submitted(), "Grace");
  writes.type("Ada");
  assert.equal(writes.shown(), "Ada");
  assert.equal(writes.submitted(), "Ada");
});

test("a setValue after a user edit replaces the edit, and a later edit wins again", () => {
  const writes = session();
  writes.type("Ada");
  assert.equal(writes.submitted(), "Ada");
  writes.setValue("/data/guest", "Grace");
  assert.equal(writes.shown(), "Grace");
  assert.equal(writes.submitted(), "Grace");
  writes.type("Ada Lovelace");
  assert.equal(writes.shown(), "Ada Lovelace");
  assert.equal(writes.submitted(), "Ada Lovelace");
});

test("toggle and visible keep working beside edits and setValue", () => {
  const writes = session();
  assert.equal(writes.detailsVisible(), false);
  writes.toggle("/data/showDetails");
  assert.equal(writes.detailsVisible(), true);
  writes.type("Ada");
  writes.setValue("/data/guest", "Grace");
  assert.equal(writes.detailsVisible(), true, "a write elsewhere leaves the flag alone");
  writes.toggle("/data/showDetails");
  assert.equal(writes.detailsVisible(), false);
  assert.equal(writes.submitted(), "Grace");
});

test("writes clear the other kind only where their paths overlap", () => {
  assert.ok(pathsOverlap("/data/a", "/data/a"));
  assert.ok(pathsOverlap("/data/a", "/data/a/b") && pathsOverlap("/data/a/b", "/data/a"));
  assert.ok(!pathsOverlap("/data/a", "/data/ab"));
  const overrides = { "/data/a": 1, "/data/b/c": 2 };
  assert.equal(overridesAfterEdit(overrides, "/data/x"), overrides, "nothing to clear keeps the same object");
  assert.deepEqual(overridesAfterEdit(overrides, "/data/b"), { "/data/a": 1 });
});
