import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { applyMessages, createEmptyA2uiState } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";
import { RenderComponent } from "../dist/core/registry.js";
import { gridItemSpans } from "../dist/core/baseComponents.js";

const styles = await readFile(new URL("../src/styles/styles.css", import.meta.url), "utf8");
const repeated = JSON.parse(await readFile(new URL("../../../../contracts/fixtures/renderer/repeated-items.json", import.meta.url), "utf8"));
const fixture = JSON.parse(await readFile(new URL("../../../../contracts/fixtures/renderer/grid-flow-layout.json", import.meta.url), "utf8"));

function makeState(components) {
  return applyMessages(createEmptyA2uiState(), [{
    version: "v1.0",
    createSurface: {
      surfaceId: "surface.layout",
      catalogId: "https://littlepress.ai/catalogs/base",
      components,
      dataModel: { data: {}, runtimeState: { answerState: "done" } },
    },
  }]);
}

function render(components, root = "root") {
  const state = makeState(components);
  const context = {
    state, registry: rendererRegistry, binding: { dataModel: state.dataModel ?? {}, itemPointer: null },
    layout: "flow", depth: 0, ancestors: [], onAction() {},
  };
  return expand(RenderComponent({ componentId: root, context }));
}

function expand(node) {
  if (node === null || node === undefined || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.flatMap((child) => expand(child));
  if (typeof node.type === "function") return expand(node.type(node.props));
  if (node.props && "children" in node.props) return { ...node, props: { ...node.props, children: expand(node.props.children) } };
  return node;
}

function elements(node) {
  if (node === null || node === undefined || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}

function textOf(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!node || typeof node !== "object") return "";
  return textOf(node.props?.children);
}

const text = (id, words, extra = {}) => ({ id, component: "LPText_Default", text: words, role: "body", ...extra });

test("a grid takes up to four columns and wraps only its spanning cells, in children order", () => {
  const tree = render([
    { id: "root", component: "LPGrid_Default", columns: 4, gap: "sm", minItemWidth: "medium",
      children: ["a", "b", "c", "d"], itemSpans: [{ columns: 2, rows: 2 }, {}, { columns: 9 }, { rows: 3 }] },
    text("a", "Alpha"), text("b", "Beta"), text("c", "Gamma", { visible: false }), text("d", "Delta"),
  ]);
  const grid = elements(tree).find((node) => node.props?.className === "lp-grid");
  assert.equal(grid.props["data-columns"], 4);
  assert.equal(grid.props["data-spans"], "true");
  const cells = elements(grid.props.children).filter((node) => node.props?.className === "lp-grid-item");
  assert.deepEqual(cells.map((cell) => [cell.props["data-column-span"], cell.props["data-row-span"], textOf(cell)]),
    [[2, 2, "Alpha"], [1, 3, "Delta"]]);
  // A hidden cell takes no place; the cells read in children order.
  assert.equal(textOf(grid), "AlphaBetaDelta");
});

test("a grid without spans renders as before, and spans are cut to the grid's columns", () => {
  const tree = render([
    { id: "root", component: "LPGrid_Default", columns: 3, gap: "md", minItemWidth: "wide", children: ["a", "b"] },
    text("a", "Alpha"), text("b", "Beta"),
  ]);
  const grid = elements(tree).find((node) => node.props?.className === "lp-grid");
  assert.equal(grid.props["data-spans"], undefined);
  assert.equal(elements(grid).filter((node) => node.props?.className === "lp-grid-item").length, 0);
  assert.deepEqual(gridItemSpans({ itemSpans: [{ columns: 4, rows: 9 }] }, 2, 2),
    [{ columns: 2, rows: 4 }, { columns: 1, rows: 1 }]);
});

function renderRepeated(id) {
  const state = applyMessages(createEmptyA2uiState(), repeated.messages);
  const context = {
    state, registry: rendererRegistry, binding: { dataModel: state.dataModel, itemPointer: null },
    layout: "flow", depth: 0, ancestors: [], onAction() {},
  };
  return { component: state.components[id], context };
}
const headings = (tree) => elements(tree).filter((node) => node.props?.className === "lp-heading").map(textOf);

test("a grid repeats over a bound array: span i is for row i and a hidden row takes no cell", () => {
  const { grid: want } = repeated.expect;
  const { component, context } = renderRepeated(want.id);
  assert.deepEqual(gridItemSpans(component, component.columns, want.spans.length).map((span) => [span.columns, span.rows]), want.spans);
  const tree = expand(RenderComponent({ componentId: want.id, context }));
  const grid = elements(tree).find((node) => node.props?.className === "lp-grid");
  assert.deepEqual(headings(grid), want.names);
  const cells = elements(grid).filter((node) => node.props?.className === "lp-grid-item");
  assert.deepEqual(cells.map((cell) => [textOf(headings(cell)), cell.props["data-column-span"], cell.props["data-row-span"]]),
    [["Kyoto", 2, 1], ["Osaka", 1, 2]]);
});

test("a hidden row that spans leaves no empty cell", () => {
  const { component, context } = renderRepeated(repeated.expect.grid.id);
  const spanned = { ...component, itemSpans: [{}, {}, {}, { columns: 2 }] };
  const tree = expand(rendererRegistry.LPGrid_Default(spanned, context));
  assert.equal(elements(tree).filter((node) => node.props?.className === "lp-grid-item").length, 0);
  assert.deepEqual(headings(tree), repeated.expect.grid.names);
});

test("the stylesheet cuts each span below the width where the grid loses a track", () => {
  const mins = { compact: 80, medium: 160, wide: 240 };
  const gaps = { xs: 6, sm: 10, md: 16, lg: 24 };
  for (const [minName, min] of Object.entries(mins)) {
    for (const [gapName, gap] of Object.entries(gaps)) {
      const [two, three, four] = [2, 3, 4].map((tracks) => tracks * min + (tracks - 1) * gap);
      const cell = `.lp-grid[data-min-item-width="${minName}"][data-gap="${gapName}"] > .lp-grid-item`;
      assert.ok(styles.includes(`@container lp-grid (width < ${two}px) { .a2ui-surface ${cell} { grid-column: span 1; } }`), `${minName}/${gapName} one track`);
      assert.ok(styles.includes(`@container lp-grid (${two}px <= width < ${three}px) { .a2ui-surface ${cell}:is(`), `${minName}/${gapName} two tracks`);
      assert.ok(styles.includes(`@container lp-grid (${three}px <= width < ${four}px) { .a2ui-surface ${cell}[data-column-span="4"]`), `${minName}/${gapName} three tracks`);
    }
  }
  // The thresholds are the shared rule's: tracks = min(columns, floor((width + gap) / (minimum + gap))).
  for (const entry of fixture.grid.cases) {
    const fit = Math.max(1, Math.floor((entry.width + entry.gap) / (entry.minItemWidth + entry.gap)));
    assert.equal(Math.min(entry.columns, 4, fit), entry.expect.tracks, entry.id);
  }
});

test("a flow wraps every item in children order, marking full-width items and aspect ratios", () => {
  const tree = render([
    { id: "root", component: "LPFlow_Default", columns: 3, gap: "sm", minItemWidth: "medium",
      children: ["a", "b", "c", "d"], itemLayouts: [{ aspectRatio: "portrait" }, {}, { fullWidth: true }, { aspectRatio: "oval" }] },
    text("a", "Alpha"), text("b", "Beta", { visible: false }), text("c", "Gamma"), text("d", "Delta"),
  ]);
  const flow = elements(tree).find((node) => node.props?.className === "lp-flow");
  assert.deepEqual([flow.props["data-columns"], flow.props["data-gap"], flow.props["data-min-item-width"]], [3, "sm", "medium"]);
  const items = elements(flow.props.children).filter((node) => node.props?.className === "lp-flow-item");
  assert.deepEqual(items.map((item) => [textOf(item), item.props["data-full-width"], item.props["data-aspect-ratio"]]),
    [["Alpha", undefined, "portrait"], ["Gamma", "true", undefined], ["Delta", undefined, undefined]]);
});

test("the stylesheet balances a flow in columns no narrower than its minimum and keeps items whole", () => {
  for (const rule of [
    ".a2ui-surface .lp-flow {", "columns: var(--lp-flow-min) var(--lp-columns);",
    ".a2ui-surface .lp-flow-item { display: grid; min-width: 0; break-inside: avoid; }",
    ".a2ui-surface .lp-flow-item + .lp-flow-item { margin-block-start: var(--lp-flow-gap); }",
    ".a2ui-surface .lp-flow-item[data-full-width=\"true\"] { column-span: all;",
    ".a2ui-surface .lp-flow-item[data-aspect-ratio=\"portrait\"] { aspect-ratio: 4 / 5; }",
  ]) assert.ok(styles.includes(rule), rule);
});

test("a tinted card mixes the theme's status colour into the surface, as the shared tone cases say", async () => {
  const tones = JSON.parse(await readFile(new URL("../../../../contracts/fixtures/renderer/tone-surfaces.json", import.meta.url), "utf8"));
  const percent = `${Math.round(tones.mix * 100)}%`;
  const edge = `${Math.round(tones.edgeAlpha * 100)}%`;
  for (const [token, colour] of [["info", "extend-blue"], ["success", "pass"], ["warning", "caution"], ["danger", "error"]]) {
    assert.match(styles, new RegExp(`--tone-${token}-surface: color-mix\\(in srgb, var\\(--${colour}, #[0-9a-f]{6}\\) ${percent}, var\\(--surface\\)\\);`));
    assert.match(styles, new RegExp(`--tone-${token}-edge: color-mix\\(in srgb, var\\(--${colour}, #[0-9a-f]{6}\\) ${edge}, transparent\\);`));
  }
  for (const [tone, token] of [["info", "info"], ["positive", "success"], ["warning", "warning"], ["danger", "danger"]]) {
    assert.ok(styles.includes(`.a2ui-surface .lp-container-card.${tone} { background: var(--tone-${token}-surface); border-color: var(--tone-${token}-edge); }`), tone);
    assert.ok(styles.includes(`.a2ui-surface .lp-stack[data-background="${tone}"] { background: var(--tone-${token}-surface); }`), tone);
  }
  const tree = render([
    { id: "root", component: "LPCard_Default", tone: "warning", padding: "standard", children: ["a"] }, text("a", "Rainy season"),
  ]);
  const card = elements(tree).find((node) => typeof node.props?.className === "string" && node.props.className.includes("lp-card"));
  assert.equal(card.props.className, "lp-card lp-container-card warning");
});
