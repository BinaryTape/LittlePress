import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { foundationKnownComponents } from "../dist/index.js";
import { rendererCatalog } from "../src/core/catalog/catalog-index.generated.ts";
import {
  coveredComponentIds,
  coveredComponents,
  describeCoverage,
  uncoveredComponents,
} from "../src/core/coverage.ts";
import { rendererIconNames } from "../src/core/catalog/icons.generated.ts";

test("renderer catalog and semantic coverage stay complete", () => {
  const report = describeCoverage();
  assert.equal(rendererCatalog.length, 69);
  assert.equal(report.catalogTotal, rendererCatalog.length);
  assert.equal(coveredComponentIds.size + uncoveredComponents.length, rendererCatalog.length);
  assert.equal(new Set(rendererCatalog.map((entry) => entry.component)).size, rendererCatalog.length);
  assert.ok(coveredComponents.length >= 29);
  for (const entry of coveredComponents) {
    assert.ok(entry.note.length > 0);
    assert.match(entry.component, /^[A-Za-z_][A-Za-z0-9_]*$/);
  }
});

test("the private extension registry has no Foundation component collisions", async () => {
  const source = await readFile(new URL("../src/core/components.full.tsx", import.meta.url), "utf8");
  const start = source.indexOf("export const semanticRendererRegistry");
  const end = source.indexOf("\n});", start);
  const names = [...source.slice(start, end).matchAll(/^\s{2}([A-Za-z_][A-Za-z0-9_]*):/gm)].map((match) => match[1]);
  const semanticNames = names;

  assert.equal(new Set(semanticNames).size, semanticNames.length);
  assert.equal(semanticNames.length, 29);
  assert.ok(semanticNames.length > 0);
  assert.ok(semanticNames.every((name) => !foundationKnownComponents.has(name)));
  assert.ok(semanticNames.every((name) => coveredComponentIds.has(name)));

  const wrapper = await readFile(new URL("../src/core/A2uiSurface.tsx", import.meta.url), "utf8");
  assert.match(wrapper, /composeRendererRegistries\(\s*foundationRendererRegistry,\s*semanticRendererRegistry/s);
  assert.match(wrapper, /componentMetadata=\{rendererPrintMetadata\}/);
  // Hosts reach Foundation's locate handle through the complete wrapper.
  assert.match(wrapper, /forwardRef<A2uiSurfaceHandle, A2uiSurfaceProps>/);
  assert.match(wrapper, /\{\.\.\.props\}\s*ref=\{ref\}/);
});

test("renderer and style entry points compose cohesive source groups", async () => {
  const rendererEntry = await readFile(new URL("../src/core/components.full.tsx", import.meta.url), "utf8");
  for (const group of ["content", "cards", "charts", "actions"]) {
    assert.match(rendererEntry, new RegExp(`from ["']\\./components/${group}\\.tsx["']`));
  }
  const groupedSources = Object.fromEntries(await Promise.all(
    ["content", "cards", "charts", "actions"].map(async (group) => [
      group,
      await readFile(new URL(`../src/core/components/${group}.tsx`, import.meta.url), "utf8"),
    ]),
  ));
  for (const renderer of ["NumberedSection", "QuoteWall", "MediaGallery", "TranscriptExcerpt"]) {
    assert.match(groupedSources.content, new RegExp(`render${renderer}`));
  }
  for (const renderer of ["TermDeck", "StepFlow", "InsightCard"]) {
    assert.match(groupedSources.cards, new RegExp(`render${renderer}`));
  }
  for (const renderer of ["BarChart", "LineChart", "RadarInsightChart", "QuadrantMap", "DivergingBarChart", "ComparisonTable"]) {
    assert.match(groupedSources.charts, new RegExp(`render${renderer}`));
  }
  for (const renderer of ["StoryEndCard", "ShareCta"]) {
    assert.match(groupedSources.actions, new RegExp(`render${renderer}`));
  }

  const styleEntry = await readFile(new URL("../src/styles/styles.css", import.meta.url), "utf8");
  for (const group of [
    "foundation-tokens",
    "primitives",
    "widget-shell",
    "content",
    "insights-social",
    "page-frame",
    "materialization",
    "print-fit",
  ]) {
    assert.match(styleEntry, new RegExp(`---- semantic-${group}\\.css ----`));
  }
});

test("full icon assets stay private and controlled, and no icon markup ships", async () => {
  assert.equal(rendererIconNames.length, 1778);
  assert.equal(new Set(rendererIconNames).size, rendererIconNames.length);
  for (const name of ["calendar", "clock", "mail", "phone", "plane", "utensils"]) {
    assert.ok(rendererIconNames.includes(name));
  }
  // AtlasIcon draws Lucide geometry with createElement; the generated module holds names only.
  const icons = await readFile(new URL("../src/core/catalog/icons.generated.ts", import.meta.url), "utf8");
  assert.doesNotMatch(icons, /<svg|<path/);
});

test("all five private style packs include explicit and system dark modes", async () => {
  const css = await readFile(new URL("../src/styles/pack-tokens.generated.css", import.meta.url), "utf8");
  for (const pack of ["neutral", "editorial", "minimal", "system", "m3"]) {
    assert.match(css, new RegExp(`\\.a2ui-surface\\[data-pack="${pack}"\\] \\{`));
    assert.match(css, new RegExp(`\\.a2ui-surface\\[data-pack="${pack}"\\]\\[data-mode="dark"\\] \\{`));
    assert.match(css, new RegExp(`\\.a2ui-surface\\[data-pack="${pack}"\\]\\[data-mode="system"\\] \\{`));
  }
});

test("print metadata remains internal to renderer catalog entries", () => {
  const semantic = rendererCatalog.filter((entry) => entry.layer === "semantic");
  assert.ok(semantic.length > 0);
  assert.ok(semantic.some((entry) => entry.printSize?.mode === "fixed"));
  assert.ok(semantic.some((entry) => entry.printSize?.mode === "prose"));
  assert.ok(semantic.some((entry) => entry.printSize?.mode === "rows"));
});

test("chart text follows the three-platform rules in the visual contract", async () => {
  const source = await readFile(new URL("../src/core/components/charts.tsx", import.meta.url), "utf8");
  const block = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
  // The bar chart and the diverging chart prefer `title` over `heading`.
  for (const name of ["const renderBarChart", "const renderDivergingBarChart"]) {
    assert.match(block(name, "</figure>"), /text\(component, "title", context\) \?\? text\(component, "heading", context\)/, name);
  }
  // The diverging chart heads its values with the unit, in the shared unit style.
  assert.match(block("const renderDivergingBarChart", "</figure>"), /className="lp-series-unit"/);
});

test("a kicker is muted only for its default tone", async () => {
  const css = await readFile(new URL("../src/styles/semantic-primitives.css", import.meta.url), "utf8");
  assert.match(css, /\.lp-kicker\.default\s*\{[^}]*color: var\(--muted\)/u);
  assert.doesNotMatch(css, /\.lp-kicker\.plain/u);
});
