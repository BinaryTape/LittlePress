import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  appearanceCssVariables,
  appearanceDataAttributes,
  resolveAppearance,
  scaleTextSize,
  systemFontStacks,
  themePresets,
} from "../dist/index.js";

const read = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
const fixture = await read("../../../../contracts/fixtures/renderer/appearance.json");
const styleTokens = await read("../../../../contracts/catalog/generated/style-tokens.json");
const css = await readFile(new URL("../src/styles/styles.css", import.meta.url), "utf8");

const resolved = (appearance, system = {}) => resolveAppearance(appearance, { system, platform: "web" }).resolved;

test("text scale follows the shared curve", () => {
  const { sizes, scales, expect } = fixture.textScale;
  scales.forEach((scale, row) => sizes.forEach((size, column) => {
    assert.equal(scaleTextSize(size, scale), expect[row][column], `${size} at ${scale}`);
  }));
});

test("larger text never shrinks and large figures grow least", () => {
  const { sizes, scales, expect } = fixture.textScale;
  for (let row = 1; row < scales.length; row += 1) {
    sizes.forEach((_, column) => assert.ok(expect[row][column] >= expect[row - 1][column]));
  }
  const at2 = (size) => expect[scales.indexOf(2)][sizes.indexOf(size)] / size;
  assert.ok(at2(16) > at2(32) && at2(32) > at2(72));
});

test("a preset sets every variable its style pack set, so components need no change", () => {
  // Atlas Lab reads alignment and dek-style; the renderer does not.
  const notInTheme = new Set(["alignment", "dek-style"]);
  for (const [id, pack] of Object.entries(styleTokens.packs)) {
    const variables = appearanceCssVariables(resolved({ theme: themePresets[id] }));
    for (const name of Object.keys(pack.modes.light)) {
      if (notInTheme.has(name)) continue;
      assert.ok(`--${name}` in variables, `${id}: --${name}`);
    }
  }
});

test("colours, type and sizes reach the CSS variables", () => {
  const variables = appearanceCssVariables(resolved({ theme: themePresets.companion }));
  assert.equal(variables["--accent"], "#A94C2A");
  assert.equal(variables["--text-reverse"], "#FFFFFF");
  assert.equal(variables["--body-medium"], "400 18px/1.55 var(--font-text)");
  assert.equal(variables["--display"], "600 54px/1.05 var(--font-display)");
  assert.equal(variables["--font-display"], "var(--sys-sans)");
  assert.equal(variables["--radius-pill"], "999px");
  assert.equal(variables["--control-tab-grow"], "1");
  assert.equal(variables["--shadow-card"], "none");
  assert.equal(variables["--body"], "var(--body-medium)");
  assert.equal(variables["--lp-min-touch"], "44px");

  const editorial = appearanceCssVariables(resolved({ theme: themePresets.editorial }));
  assert.equal(editorial["--font-text"], "'STIX Two Text', var(--sys-serif)");
  assert.equal(editorial["--shadow-card"], "0px 1px 2px 0px #1F1E1B0A");
});

test("text scale, bold text, dark mode, high contrast and touch targets change the variables", () => {
  const base = appearanceCssVariables(resolved({ theme: themePresets.companion }));
  const large = appearanceCssVariables(resolved({ theme: themePresets.companion, textScale: 2 }));
  assert.equal(large["--body-medium"], "400 30px/1.55 var(--font-text)");
  assert.equal(large["--display"], "600 59.26px/1.05 var(--font-display)");
  assert.ok(Number.parseFloat(large["--size-control"]) > Number.parseFloat(base["--size-control"]));
  assert.equal(large["--space-md"], base["--space-md"], "spacing stays fixed");

  const system = appearanceCssVariables(resolved({ theme: themePresets.companion }, { textScale: 1.25 }));
  assert.equal(system["--lp-text-scale"], "1.25");

  const bold = appearanceCssVariables(resolved({ theme: themePresets.companion, boldText: true }));
  assert.equal(bold["--body-medium"], "700 18px/1.55 var(--font-text)");

  const dark = appearanceCssVariables(resolved({ theme: themePresets.companion, colorMode: "dark" }));
  assert.equal(dark["--surface"], "#211E1B");

  const high = appearanceCssVariables(resolved({ theme: themePresets.companion, contrast: "high" }));
  assert.equal(high["--text-variant"], high["--text"]);

  const touch = appearanceCssVariables(resolved({ theme: themePresets.companion, minTouchTarget: 64 }));
  assert.equal(touch["--lp-min-touch"], "64px");
});

test("control shapes come from the theme, not the preset name", () => {
  const shape = (id, extra = {}) => {
    const { "data-fields": fields, "data-tabs": tabs, "data-tabs-full": full } = appearanceDataAttributes(resolved({ theme: themePresets[id], ...extra }));
    return [fields, tabs, full];
  };
  assert.deepEqual(shape("neutral"), ["standard", "underline", "false"]);
  assert.deepEqual(shape("editorial"), ["filled", "segmented", "false"]);
  assert.deepEqual(shape("system"), ["filled", "segmented", "true"]);
  assert.deepEqual(shape("m3"), ["filled", "underline", "true"]);
  assert.deepEqual(shape("companion"), ["filled", "segmented", "true"]);
  const custom = { ...themePresets.neutral, id: "custom", controls: { tabs: "segmented", fields: "filled" } };
  assert.deepEqual(shape("neutral", { theme: custom }), ["filled", "segmented", "false"]);
});

test("motion, contrast and large text are attributes the stylesheet selects on", () => {
  const attributes = appearanceDataAttributes(resolved({ textScale: 1.5, reducedMotion: true, contrast: "high", colorMode: "dark" }));
  assert.equal(attributes["data-text-scale"], "large");
  assert.equal(attributes["data-reduced-motion"], "true");
  assert.equal(attributes["data-contrast"], "high");
  assert.equal(attributes["data-mode"], "dark");
  assert.equal(appearanceDataAttributes(resolved({ textScale: 1.4 }))["data-text-scale"], "normal");
});

test("the stylesheet selects control shapes by attribute, never by preset name", () => {
  const componentRules = css.slice(css.indexOf("---- semantic-foundation-tokens.css ----"));
  assert.doesNotMatch(componentRules, /\[data-pack="(editorial|minimal|system|m3)"\]/);
  assert.match(componentRules, /\.a2ui-surface\[data-fields="filled"\] \.lp-field-shell/);
  assert.match(componentRules, /\.a2ui-surface\[data-tabs="segmented"\] \.lp-tab-list/);
  assert.match(componentRules, /\.a2ui-surface\[data-tabs="underline"\]\[data-tabs-full="true"\] \.lp-tab\b/);
  assert.match(css, /\.a2ui-surface\[data-reduced-motion="true"\]/);
  assert.match(css, /\.a2ui-surface\[data-text-scale="large"\] \.lp-stack\[data-axis="horizontal"\]/);
});

test("the surface draws from the Host's appearance and ignores the message's style pack", async () => {
  const source = await readFile(new URL("../src/core/FoundationA2uiSurface.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /rendererHints\.stylePack/);
  assert.doesNotMatch(source, /rendererHints\.mode/);
  assert.match(source, /useSurfaceAppearance\(/);
});

test("the Host's variables carry the same system font stacks as the stylesheet", () => {
  for (const name of ["sys-sans", "sys-serif", "sys-mono"]) {
    assert.equal(systemFontStacks[`--${name}`], styleTokens.fontStacks[name], name);
  }
});
