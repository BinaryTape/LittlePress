import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  MAX_HTTPS_URL_LENGTH,
  MAX_STABLE_ID_LENGTH,
  hasDuplicateNfcIds,
  validDisplayText,
  validHttpsUrl,
  validStableId,
  validateContract,
} from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, "../../../../contracts/fixtures/renderer/host-values.json");

test("contracts host-values validators conform to shared two-layer host-values.json fixture", async () => {
  const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
  const { compiler, renderer } = fixture;

  for (const entry of compiler.httpsUrlCases) {
    const got = validHttpsUrl(entry.value, entry.maxLen ?? MAX_HTTPS_URL_LENGTH);
    assert.equal(got, entry.expected !== null ? entry.value : null, `compiler.httpsUrl: ${entry.name}`);
  }

  for (const entry of compiler.displayTextCases) {
    const got = validDisplayText(entry.value, entry.maxLen);
    assert.equal(got, entry.valid ? entry.value : null, `compiler.displayText: ${entry.name}`);
  }

  for (const entry of renderer.stableIdCases) {
    const got = validStableId(entry.value, entry.maxLen ?? MAX_STABLE_ID_LENGTH);
    assert.equal(got, entry.valid ? entry.value : null, `renderer.stableId: ${entry.name}`);
  }

  for (const entry of renderer.nfcDedupeCases) {
    assert.equal(!hasDuplicateNfcIds(entry.ids), entry.unique, `renderer.nfcDedupe: ${entry.name}`);
  }

  // Front-door TS AnswerCompileRequest accepts Unicode domains for Python compiler normalization.
  const issues = validateContract("AnswerCompileRequest", compiler.roundTripCase.request);
  assert.deepEqual(issues, [], "AnswerCompileRequest should accept Unicode-domain roundTripCase");
});
