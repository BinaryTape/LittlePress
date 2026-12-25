import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { resolveAppearance, themePresets } from "../dist/index.js";
import { surfaceLanguage } from "../dist/controls/fieldMessages.js";
import { appearanceCssVariables, printCssVariables } from "../dist/core/appearance/css.js";

// Printing itself is checked in a browser: test/package-host/browser-check.mjs.

const source = (path) => readFile(new URL(`../src/${path}`, import.meta.url), "utf8");
const styles = await source("styles/browser-print.css");

test("a dark surface prints in its theme's light colours", () => {
  for (const [id, theme] of Object.entries(themePresets)) {
    for (const contrast of ["standard", "high"]) {
      const appearance = (colorMode) => resolveAppearance({ theme, colorMode, contrast }, { platform: "web" });
      const light = appearanceCssVariables(appearance("light").resolved);
      const dark = appearanceCssVariables(appearance("dark").resolved);
      const print = printCssVariables(appearance("dark"));
      for (const name of Object.keys(light)) {
        // Paper shows no shadows.
        if (light[name] === dark[name] || name.includes("shadow")) continue;
        const printName = name.replace("--", "--lp-print-");
        assert.equal(print[printName], light[name], `${id}, ${contrast} contrast: ${printName}`);
        assert.ok(styles.includes(`${name}: var(${printName}) !important;`), `${id}: the print styles set ${name}`);
      }
      assert.deepEqual(printCssVariables(appearance("light")), {}, `${id}: a light surface needs none`);
    }
  }
});

test("a stack keeps its gaps on paper", async () => {
  const gaps = [...(await source("styles/semantic-primitives.css")).matchAll(/\.lp-stack\[data-gap="(\w+)"\] \{ --lp-stack-gap: (\d+px); \}/g)];
  assert.deepEqual(gaps.map(([, name]) => name), ["xs", "sm", "md", "lg"]);
  for (const [, name, size] of gaps) {
    const rule = styles.split("\n").find((line) => line.includes(`.lp-stack[data-gap="${name}"]`));
    assert.ok(rule?.endsWith(`> * + .lp-stack { margin-block-start: ${size}; }`), `${name}: ${size}`);
  }
});

test("a Fixed Layout page keeps its own geometry on paper", () => {
  const rules = styles.split("\n").filter((line) => line.startsWith("  .") || line.startsWith("  :"));
  assert.ok(rules.length > 40);
  for (const rule of rules) assert.match(rule, /^ {2}\.a2ui-surface(\[data-mode="dark"\])?:not\(\.a2ui-surface-print\)/);
});

test("the surface names its language and each tab panel its label", async () => {
  assert.equal(surfaceLanguage({ language: "zh-CN" }), "zh-CN");
  assert.equal(surfaceLanguage({ locale: "en", language: "zh-CN" }), "en");
  for (const hints of [undefined, {}, { language: "" }, { language: 7 }]) assert.equal(surfaceLanguage(hints), undefined);
  assert.match(await source("core/FoundationA2uiSurface.tsx"), /lang=\{surfaceLanguage\(state\.rendererHints\)\}/);
  assert.match(await source("controls/formComponents.tsx"), /className="lp-tab-panel"\s+data-label=\{labels\[index\]\}/);
});
