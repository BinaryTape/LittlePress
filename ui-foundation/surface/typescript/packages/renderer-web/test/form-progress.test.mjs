import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { readA2uiSurfaceStateFromMessages } from "../src/index.ts";
import { formSubmitIsEnabled } from "../src/controls/controlState.ts";
import { formProgressCopy, formSubmitState, requiredFieldsLeftCopy, requiredShown, validateForm } from "../src/controls/formProgress.ts";

const fixture = JSON.parse(await readFile(new URL("../../../../contracts/fixtures/renderer/form-progress.json", import.meta.url), "utf8"));

function stateFor(entry) {
  const messages = structuredClone(fixture.messages);
  const model = messages[0].createSurface.dataModel;
  Object.assign(model.data.signup, entry.signup);
  model.runtimeState.answerState = entry.answerState ?? "done";
  return readA2uiSurfaceStateFromMessages(messages);
}

function check(state) {
  const form = state.components[fixture.formId];
  const validation = validateForm(state, form, { dataModel: state.dataModel, itemPointer: null }, ["root"]);
  const streaming = state.dataModel.runtimeState.answerState === "streaming";
  const available = formSubmitIsEnabled({ hasSubmitAction: true, disabled: form.disabled === true || streaming, pending: false, paused: false });
  return { form, validation, submit: formSubmitState(available, validation) };
}

for (const entry of fixture.cases) {
  test(`form progress: ${entry.name}`, () => {
    const state = stateFor(entry);
    const { validation, submit } = check(state);
    const first = validation.firstInvalid ? state.components[validation.firstInvalid.componentId].fieldId : null;
    assert.deepEqual(
      { requiredDone: validation.requiredDone, requiredTotal: validation.requiredTotal, firstInvalid: first, submit },
      entry.expect,
    );
  });
}

test("form progress copy follows the surface locale", () => {
  for (const entry of fixture.copy) {
    const copy = formProgressCopy(entry.done, entry.total, entry.locale);
    assert.deepEqual({ shown: copy.shown, spoken: copy.spoken, left: requiredFieldsLeftCopy(entry.total - entry.done, entry.locale) },
      { shown: entry.shown, spoken: entry.spoken, left: entry.left });
  }
});

test("hidden and disabled controls are left out of the count and of the submit", () => {
  const state = stateFor({ signup: { invoice: true } });
  const { validation } = check(state);
  const keys = validation.fields.map((field) => state.components[field.componentId].fieldId);
  // The disabled referral code is never checked; the company field counts once its box shows.
  assert.deepEqual(keys, ["name", "email", "date", "track", "site", "invoice", "company", "terms"]);
  const hidden = check(stateFor({ signup: { invoice: false } })).validation;
  assert.ok(!hidden.fields.some((field) => field.componentId === "b1.s1.e1"));
});

test("progress reads the drafted values the fields show", () => {
  // The binding holds the user's local drafts over the Host's data model; the count follows them.
  const state = stateFor({});
  const drafted = structuredClone(state.dataModel);
  Object.assign(drafted.data.signup, { name: "Ada Lovelace", email: "ada@example.com" });
  const validation = validateForm(state, state.components[fixture.formId], { dataModel: drafted, itemPointer: null }, ["root"]);
  assert.equal(validation.requiredDone, 2);
  assert.equal(state.components[validation.firstInvalid.componentId].fieldId, "date");
});

test("each field's key is the draft key its wrapper carries", () => {
  const state = stateFor({});
  const { validation } = check(state);
  assert.equal(validation.fields[0].key, JSON.stringify(["b1", "name", null]));
});

test("a control its author disabled is not marked required; a held one keeps its mark", () => {
  const state = stateFor({});
  const fieldId = (id) => state.components[id].fieldId;
  const marked = Object.values(state.components).filter((c) => c.fieldId && requiredShown(c)).map((c) => c.fieldId);
  // The referral code is `required disabled`: it is neither counted nor marked.
  assert.deepEqual(marked, ["name", "email", "date", "track", "company", "terms"]);
  assert.equal(fieldId("b1.e5"), "code");
  assert.equal(requiredShown(state.components["b1.e5"]), false);
  // Streaming holds every control without touching its own `disabled`, so the marks stay.
  const streaming = stateFor({ signup: {}, answerState: "streaming" });
  assert.equal(requiredShown(streaming.components["b1.e1"]), true);
});
