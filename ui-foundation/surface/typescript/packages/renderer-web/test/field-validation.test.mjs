import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { validateFieldValue } from "../src/controls/fieldValidation.ts";

// The same table is asserted by the Compose renderer
// (sdk-renderer-compose/src/jvmTest/.../FieldValidationConformanceTest.kt) and the SwiftUI
// renderer (LittlePressSDKTests/FieldValidationConformanceTests.swift) from synced copies.
const fixture = JSON.parse(await readFile(
  new URL("../../../../contracts/fixtures/renderer/field-validation.json", import.meta.url),
  "utf8",
));

test("the shared field validation cases hold on Web", () => {
  assert.ok(fixture.cases.length > 50);
  for (const entry of fixture.cases) {
    const actual = validateFieldValue(entry.component, entry.props, entry.value);
    assert.deepEqual(
      actual === null ? null : { error: actual.errorCode, message: actual.message },
      entry.error === null ? null : { error: entry.error, message: entry.message },
      entry.id,
    );
  }
});
