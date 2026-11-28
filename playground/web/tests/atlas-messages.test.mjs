import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { hasMessage } from "@littlepress/atlas-lab/locale";

const atlasDir = new URL("../src/atlas/", import.meta.url);

/**
 * The Atlas pages (src/atlas) take their words from Atlas's message table. A missing key renders
 * as the key itself and a missing English entry as Chinese, so every key the pages name must be
 * in both languages. Keys are also passed through arrays (the design tokens' colour, type and
 * radius roles), which no `t("…")` literal names: pruning by literal use alone deleted 31 of
 * them on 2026-09-19.
 */
test("every message key the Atlas pages use exists in both interface languages", async () => {
  const files = (await readdir(atlasDir)).filter((name) => /\.tsx?$/.test(name));
  const sources = await Promise.all(files.map((name) => readFile(new URL(name, atlasDir), "utf8")));
  const source = sources.join("\n");
  const keys = new Set([
    ...[...source.matchAll(/\bt\("(\w+)"/g)].map((match) => match[1]),
    ...[...source.matchAll(/"((?:color|type|radius|tokenRule)[A-Z0-9]\w*)"/g)].map((match) => match[1]),
    ...[...source.matchAll(/label: t\("(\w+)"\)/g)].map((match) => match[1]),
  ]);
  for (const key of ["availableIn", "groupByType", "groupByScenario", "colorBackground", "typeDisplay", "radiusPill", "tokenRule4", "overview", "rules"]) {
    assert.ok(keys.has(key), `the key scan no longer finds ${key}`);
  }
  assert.ok(keys.size > 80, `expected the Atlas pages to use more than 80 keys, found ${keys.size}`);
  for (const key of keys) {
    assert.ok(hasMessage("zh", key), `zh is missing ${key}`);
    assert.ok(hasMessage("en", key), `en is missing ${key}`);
  }
});
