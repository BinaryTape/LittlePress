import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readA2uiSurfaceState } from "@littlepress/web";

const presets = JSON.parse(
  readFileSync(new URL("../lib/presets.generated.json", import.meta.url), "utf8"),
);

test("every curated real website preset parses into a valid LittlePress surface", () => {
  const entries = Object.values(presets);
  assert.ok(entries.length >= 8, "expected at least 8 staged presets");
  for (const entry of entries) {
    assert.ok(!entry.prompt.toLowerCase().includes("fictional"), `unexpected fixture phrasing in ${entry.id}`);
    const state = readA2uiSurfaceState(entry.artifact);
    assert.ok(state, `failed to read surface state for ${entry.id}`);
  }
});
