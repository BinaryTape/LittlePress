import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";

import {
  checkTheme,
  completeTheme,
  contrastPairs,
  contrastRatio,
  minimumContrast,
  minimumHighContrast,
  aegisAppearance,
  resolveAppearance,
  themePresets,
} from "../dist/index.js";

// The same cases are asserted by the Compose and SwiftUI renderers from synced copies, so a Host's
// appearance resolves to the same colours, weights and sizes on every platform.
const read = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const fixture = await read("../../../../contracts/fixtures/renderer/appearance.json");
const presetExport = await read("../../../../contracts/catalog/generated/theme-presets.json");
const schema = await read("../../../../contracts/schema/appearance.json");

const clone = (value) => JSON.parse(JSON.stringify(value));
function mergePatch(target, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return clone(patch);
  const result = target && typeof target === "object" && !Array.isArray(target) ? clone(target) : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete result[key];
    else result[key] = mergePatch(result[key], value);
  }
  return result;
}
const themeOf = (reference) => (typeof reference === "string"
  ? themePresets[reference]
  : mergePatch(themePresets[reference.base], reference.patch));

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateAppearance = ajv.compile(schema);
const validateTheme = (theme) => validateAppearance({ theme });

test("the shipped presets are the generated export", () => {
  assert.deepEqual(themePresets, presetExport.presets);
  assert.deepEqual(Object.keys(themePresets), ["neutral", "editorial", "minimal", "system", "m3", "companion"]);
});

test("every preset matches the schema and passes the contrast check in both modes", () => {
  for (const [id, theme] of Object.entries(themePresets)) {
    assert.ok(validateTheme(theme), `${id}: ${JSON.stringify(validateAppearance.errors)}`);
    // checkTheme paints translucent colours over what they sit on before measuring contrast.
    assert.deepEqual(checkTheme(theme), [], id);
  }
});

test("the fixture's contrast rule is the one the SDK applies", () => {
  assert.deepEqual(fixture.contrast, {
    minimum: minimumContrast,
    highMinimum: minimumHighContrast,
    pairs: contrastPairs.map((pair) => [...pair]),
  });
});

for (const item of fixture.themeChecks) {
  test(`theme check: ${item.name}`, () => {
    const theme = mergePatch(themePresets[item.base], item.patch);
    assert.deepEqual(checkTheme(theme), item.problems);
    // The JSON Schema and the SDK agree on shape: only contrast is beyond the schema.
    const shapeProblems = item.problems.filter((problem) => problem.code !== "contrast");
    assert.equal(validateTheme(theme), shapeProblems.length === 0, JSON.stringify(validateAppearance.errors));
  });
}

for (const item of fixture.completion) {
  test(`completion: ${item.name}`, () => {
    const complete = completeTheme(mergePatch(themePresets[item.base], item.patch));
    const mode = complete[item.mode];
    assert.deepEqual(mode.color, item.expect.color);
    assert.deepEqual(mode.controlColor, item.expect.controlColor);
    assert.deepEqual(mode.shadow, item.expect.shadow);
    const { tabs, tabsFullWidth, fields } = complete.controls;
    assert.deepEqual({ tabs, tabsFullWidth, fields }, item.expect.controls);
  });
}

for (const item of fixture.resolution) {
  test(`resolution: ${item.name}`, () => {
    const appearance = { ...item.appearance };
    if (appearance.theme !== undefined) appearance.theme = themeOf(appearance.theme);
    // `fallbackTheme`: the theme in use before this change (a provider passes it back in).
    const fallbackTheme = item.fallbackTheme === undefined ? undefined : themeOf(item.fallbackTheme);
    const { resolved, problems } = resolveAppearance(appearance, { system: item.system, platform: item.platform, fallbackTheme });
    const expect = item.expect;
    for (const key of ["themeId", "mode", "contrast", "textScale", "boldText", "reducedMotion", "minTouchTarget"]) {
      assert.equal(resolved[key], expect[key], key);
    }
    assert.deepEqual(Object.fromEntries(Object.entries(resolved.type).map(([role, value]) => [role, value.weight])), expect.weights);
    assert.deepEqual(resolved.color, expect.color);
    assert.deepEqual(resolved.controlColor, expect.controlColor);
    assert.deepEqual(problems, expect.problems);
    assert.deepEqual(aegisAppearance(resolved), expect.aegis, "aegis");
    if (resolved.contrast === "high") {
      const c = resolved.color;
      for (const [foreground, background] of [["accent", "surface"], ["accent", "surfaceVariant"], ["onAccent", "accent"]]) {
        assert.ok(contrastRatio(c[foreground], c[background]) >= minimumHighContrast, `${foreground}/${background}`);
      }
      assert.ok(contrastRatio(c.outline, c.surface) >= minimumContrast, "outline/surface");
      assert.equal(c.textVariant, c.text);
    }
  });
}

test("a refused theme keeps the theme in use before", () => {
  const before = themePresets.companion;
  const refused = mergePatch(themePresets.editorial, { dark: null });
  const { theme, resolved, problems } = resolveAppearance({ theme: refused }, { fallbackTheme: before });
  assert.equal(theme, before);
  assert.equal(resolved.themeId, "companion");
  assert.deepEqual(problems, [{ path: "theme.dark", code: "missing" }]);
});

test("resolving never throws on values of the wrong type", () => {
  const { resolved, problems } = resolveAppearance({ textScale: "2", minTouchTarget: Number.NaN, theme: "companion" });
  assert.equal(resolved.textScale, 1);
  assert.equal(resolved.themeId, "neutral");
  assert.deepEqual(problems.map((problem) => problem.path), ["theme", "textScale", "minTouchTarget"]);
});

test("an Aegis program's appearance stays inside the runtime's ranges", () => {
  const { resolved } = resolveAppearance({ theme: themePresets.companion, textScale: 3 }, { platform: "web" });
  const values = aegisAppearance(resolved);
  // Companion's 56 px control at scale 3 would be 140 px; the runtime accepts at most 128.
  assert.equal(values.controlHeight, 128);
  for (const size of Object.values(values.text)) assert.ok(size >= 8 && size <= 96, String(size));
  // Android hands its sp conversion in; the result is still kept in range.
  assert.equal(aegisAppearance(resolved, (size) => size * 4).text.body, 96);
});

test("an unknown field is a warning: the theme is used without it, other problems still refuse it", () => {
  const newer = mergePatch(themePresets.companion, { radius: { chip: 10 } });
  const before = JSON.stringify(newer);
  const used = resolveAppearance({ theme: newer }, { fallbackTheme: themePresets.neutral });
  assert.equal(used.resolved.themeId, "companion");
  assert.equal("chip" in used.theme.radius, false, "the unknown field does not reach drawing");
  assert.equal(JSON.stringify(newer), before, "the Host's theme is not changed");
  assert.deepEqual(used.problems, [{ path: "theme.radius.chip", code: "unknown" }]);
  // Tools that write themes still see it: checkTheme lists it.
  assert.deepEqual(checkTheme(newer), [{ path: "radius.chip", code: "unknown" }]);
  // An unknown field does not hide a contrast failure.
  const unreadable = mergePatch(newer, { light: { color: { text: themePresets.companion.light.color.background } } });
  const refused = resolveAppearance({ theme: unreadable }, { fallbackTheme: themePresets.neutral });
  assert.equal(refused.resolved.themeId, "neutral");
  assert.ok(refused.problems.some((problem) => problem.code === "contrast"));
});
