import assert from "node:assert/strict";
import test from "node:test";

import { LITTLEPRESS_CATALOG_ID, LITTLEPRESS_CATALOG_VERSION, validateCatalogMessages } from "../dist/catalogValidation.js";

const create = { version: "v1.0", createSurface: { surfaceId: "s", catalogId: LITTLEPRESS_CATALOG_ID } };
const STACK = { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children: [] };
const update = (components) => ({ version: "v1.0", updateComponents: { surfaceId: "s", components } });

test("exports the catalog identity", () => {
  assert.equal(LITTLEPRESS_CATALOG_ID, "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json");
  assert.equal(LITTLEPRESS_CATALOG_VERSION, "1.0.0");
});

test("accepts catalog components and ignores empty or non-array input", () => {
  assert.deepEqual(validateCatalogMessages([create, update([STACK])]), []);
  assert.deepEqual(validateCatalogMessages([]), []);
  assert.deepEqual(validateCatalogMessages("x"), []);
});

test("rejects unknown components and stray properties with indexed paths", () => {
  const unknown = validateCatalogMessages([create, update([{ id: "root", component: "Nope" }])]);
  assert.ok(unknown.length > 0);
  assert.ok(unknown.some((issue) => issue.path.startsWith("/a2ui/messages/1/updateComponents/components/0")));
  const stray = validateCatalogMessages([update([{ ...STACK, bogus: 1 }])]);
  assert.ok(stray.length > 0);
});
