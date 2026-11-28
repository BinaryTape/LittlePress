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
} from "../dist/answer/hostValues.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, "../../../../contracts/fixtures/renderer/host-values.json");

test("renderer-web hostValues conforms to shared renderer host-values.json fixture", async () => {
  const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
  const { compiler, renderer } = fixture;

  for (const entry of renderer.httpsUrlCases) {
    const got = validHttpsUrl(entry.value, entry.maxLen ?? MAX_HTTPS_URL_LENGTH);
    assert.equal(got, entry.valid ? entry.value : null, `renderer.httpsUrl: ${entry.name}`);
  }

  for (const entry of renderer.displayTextCases) {
    const got = validDisplayText(entry.value, entry.maxLen);
    assert.equal(got, entry.valid ? entry.value : null, `renderer.displayText: ${entry.name}`);
  }

  for (const entry of renderer.stableIdCases) {
    const got = validStableId(entry.value, entry.maxLen ?? MAX_STABLE_ID_LENGTH);
    assert.equal(got, entry.valid ? entry.value : null, `renderer.stableId: ${entry.name}`);
  }

  for (const entry of renderer.nfcDedupeCases) {
    assert.equal(!hasDuplicateNfcIds(entry.ids), entry.unique, `renderer.nfcDedupe: ${entry.name}`);
  }

  // Compiler-normalized round-trip artifact URLs must all pass the ASCII-only Web renderer gate.
  for (const source of compiler.roundTripCase.expectedSourceUrls) {
    assert.equal(validHttpsUrl(source.url), source.url, `roundTrip source url: ${source.id}`);
    if (source.faviconUrl) {
      assert.equal(validHttpsUrl(source.faviconUrl), source.faviconUrl, `roundTrip faviconUrl: ${source.id}`);
    }
  }
  for (const [entityId, urls] of Object.entries(compiler.roundTripCase.expectedEntityUrls)) {
    assert.equal(validHttpsUrl(urls.url), urls.url, `roundTrip entity url: ${entityId}`);
    assert.equal(validHttpsUrl(urls.imageUrl), urls.imageUrl, `roundTrip entity imageUrl: ${entityId}`);
  }
});
