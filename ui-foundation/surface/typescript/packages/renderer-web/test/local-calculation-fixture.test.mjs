import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { readBindingPointer, resolvePointerIn } from "../src/core/binding.ts";
import { calculationMessage, createCalculationSession, isCalculationFailure } from "../src/controls/calculations.ts";
import { amountsUnavailable, fieldCopy } from "../src/controls/fieldMessages.ts";
import { writePointer } from "../src/core/pointer.ts";
import { applyMessages, createEmptyA2uiState } from "../src/core/state.ts";
import { calculationInputErrors } from "../src/controls/inputDrafts.ts";

// The same file is asserted by the Compose renderer
// (sdk-renderer-compose/src/jvmTest/.../LocalCalculationConformanceTest.kt) and the SwiftUI
// renderer (LittlePressSDKTests/LocalCalculationConformanceTests.swift) from synced copies.
const fixtures = new URL("../../../../contracts/fixtures/renderer/", import.meta.url);
const fixture = JSON.parse(await readFile(new URL("local-calculation.json", fixtures), "utf8"));
const quoteArtifact = JSON.parse(await readFile(new URL(fixture.quote.artifact, fixtures), "utf8"));

/** One input snapshot, read the way `FoundationA2uiSurface` reads it: only `/data`, refused fields fail. */
function snapshot(dataModel, errors) {
  return createCalculationSession((path, itemPointer) => {
    const current = { dataModel, itemPointer };
    const absolute = readBindingPointer({ path }, current);
    if (!absolute || (absolute !== "/data" && !absolute.startsWith("/data/"))) {
      return { error: { kind: "calculation-error", code: "invalid_calculation" } };
    }
    const error = errors.get(absolute);
    return error ? { error } : { value: resolvePointerIn(current, path) };
  });
}

const shown = result => isCalculationFailure(result) ? { error: result.code } : { value: result };

test("the shared calculation cases hold on Web", () => {
  assert.ok(fixture.cases.length > 90);
  for (const entry of fixture.cases) {
    const model = entry.model ?? { ...fixture.model, data: { ...fixture.model.data, ...entry.data } };
    const errors = new Map((entry.invalid ?? []).map(path => [path, { kind: "calculation-error", code: "invalid_input", path }]));
    const result = snapshot(model, errors).resolve(entry.expression, entry.item ?? null);
    assert.deepEqual(shown(result), entry.expected, entry.id);
  }
});

test("the shared calculation reasons and words hold on Web", () => {
  for (const [locale, reasons] of Object.entries(fixture.messages)) {
    for (const [code, text] of Object.entries(reasons)) {
      assert.equal(calculationMessage({ kind: "calculation-error", code }, locale), text, `${locale} ${code}`);
    }
  }
  // A field's own message, when it has one, is the reason.
  assert.equal(calculationMessage({ kind: "calculation-error", code: "invalid_input", message: "Quantity: Enter a whole number." }, "zh-CN"),
    "Quantity: Enter a whole number.");
  for (const [locale, words] of Object.entries(fixture.copy)) {
    assert.equal(fieldCopy(locale).unavailable, words.unavailable, locale);
    assert.equal(amountsUnavailable(locale), words.amountsUnavailable, locale);
  }
});

test("a refused field gives the calculations reading it the shared message", () => {
  for (const entry of fixture.fieldMessages) {
    const state = applyMessages(createEmptyA2uiState(), [{ version: "v1.0", createSurface: {
      surfaceId: "field",
      dataModel: { data: { field: entry.value } },
      metadata: { extensions: { littlepress: entry.hints } },
      components: [{ id: "root", component: entry.component, fieldId: "field", valuePath: "/data/field", value: { path: "/data/field" }, ...entry.props }],
    } }]);
    const error = calculationInputErrors(state, state.dataModel, new Set()).get("/data/field");
    assert.equal(error?.message ?? null, entry.expected, entry.id);
  }
});

test("the interactive quote follows the shared edits and Host updates on Web", () => {
  const state = applyMessages(createEmptyA2uiState(), quoteArtifact.messages);
  let model = state.dataModel;
  for (const step of fixture.quote.steps) {
    for (const change of [step.edit, step.hostUpdate]) if (change) model = writePointer(model, change.path, change.value);
    const errors = calculationInputErrors({ ...state, dataModel: model }, model, new Set());
    const session = snapshot(model, errors);
    for (const [id, key] of Object.entries(fixture.quote.reads)) {
      assert.deepEqual(shown(session.resolve(state.components[id][key])), step.expect[id], `${step.id} ${id}`);
    }
    assert.deepEqual(Object.fromEntries([...errors].map(([path, error]) => [path, error.message])), step.fieldErrors, step.id);
  }
});
