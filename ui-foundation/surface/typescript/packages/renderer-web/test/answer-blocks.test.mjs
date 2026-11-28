import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { applyMessages, createEmptyA2uiState } from "../dist/index.js";
import { rendererRegistry as foundationRendererRegistry } from "../dist/internal/dsh.js";
import { codeBody, tableParts, tablePlacement, tableRows } from "../dist/answer/answerComponents.js";
import { MATH_LINK_UNDERLINE_DESCENT_EM, MATH_LINK_UNDERLINE_GAP_EM, MATH_LINK_UNDERLINE_THICKNESS_EM, syncScrollable } from "../dist/answer/math.js";
import { createActionSession, surfaceIsStreaming } from "../dist/controls/actionDispatch.js";
import { layoutTableColumns, placeTableCells } from "../dist/answer/tableLayout.js";
import { readScatterChart, scatterTable } from "../dist/core/components/seriesCharts.js";

// The same fixtures are asserted by Compose (sdk-renderer-compose) and SwiftUI
// (LittlePressSDKTests) from synced copies, so a whole answer reads the same everywhere.
const read = async (name) => JSON.parse(await readFile(
  new URL(`../../../../contracts/fixtures/renderer/${name}`, import.meta.url), "utf8"));
const blocks = await read("answer-blocks.json");
const streamingFixture = await read("answer-streaming.json");
const layout = await read("table-layout.json");

const state = applyMessages(createEmptyA2uiState(), blocks.messages);
const component = (id) => state.components[id];
const context = (extra = {}) => ({
  state, binding: { dataModel: state.dataModel ?? {}, itemPointer: null }, valueFunctions: undefined,
  ancestors: [], depth: 0, onAction() {}, ...extra,
});
const render = (id, extra) => foundationRendererRegistry[component(id).component](component(id), context(extra));

/** Depth-first list of every React element under `node`; components are not expanded. */
function elements(node) {
  if (node === null || node === undefined || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  const own = typeof node.type === "function" && node.type.name === "SpanNode" ? expandSpan(node) : node;
  return [own, ...elements(own.props?.children)];
}
/** A span node has no hooks, so it can be expanded in place to see what it draws. */
function expandSpan(node) {
  return node.type(node.props);
}
function textOf(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!node || typeof node !== "object") return "";
  if (node.type === "br") return "\n";
  const own = typeof node.type === "function" && node.type.name === "SpanNode" ? expandSpan(node) : node;
  return textOf(own.props?.children);
}

test("the fixture's links reach the renderer intact, not resolved away", () => {
  const span = component("b2").content[5];
  assert.deepEqual(span.action, { functionCall: { call: "openUrl", args: { url: "https://example.com/loan-rules" } } });
});

test("rich text draws every span with its marks and a hard break as a line break", () => {
  for (const [id, expected] of Object.entries(blocks.expect.richText)) {
    const tree = render(id);
    // Web draws typeset formulas instead of their source (see the inline formula test).
    if (!blocks.expect.inlineMath[id]) assert.equal(textOf(tree), expected.text, id);
    if (expected.headingLevel) assert.equal(tree.type, `h${expected.headingLevel}`, id);
  }
  const tags = new Set(elements(render("b6.p1")).map((element) => element.type));
  for (const tag of ["s", "em", "strong", "u"]) assert.ok(tags.has(tag), tag);
  assert.ok(elements(render("b2")).some((element) => element.props?.className === "lp-inline-code"));
});

test("each link is its own action, named by the span's path in the props", () => {
  for (const link of blocks.expect.links) {
    const anchor = elements(render(link.component)).find((element) => element.type === "a" && element.props["data-action-key"] === link.path);
    assert.ok(anchor, link.path);
    assert.equal(anchor.props.href, link.url);
    assert.equal(textOf(anchor.props.children), link.text);
  }
});

test("a link in a block that is still streaming cannot be tapped yet", () => {
  const open = { ...component("b11"), streaming: true };
  const tree = foundationRendererRegistry[open.component](open, context());
  assert.equal(elements(tree).filter((element) => element.type === "a").length, 0);
  assert.equal(elements(tree).filter((element) => element.props?.["data-pending-link"] === "true").length, 2);
});

test("two links in one paragraph keep separate states: a pending one does not block the other", async () => {
  let release;
  const session = createActionSession(() => ({
    canHandle: () => true,
    execute: () => new Promise((resolve) => { release = resolve; }),
  }), () => {});
  // When the Host accepts openUrl, inline links render as <button> (no native <a href> bypass).
  const buttons = elements(render("b11", { actionSession: session })).filter((element) => element.type === "button" && element.props?.className === "lp-answer-link");
  assert.equal(buttons.length, 2);
  assert.equal(elements(render("b11", { actionSession: session })).filter((element) => element.type === "a").length, 0);
  buttons[0].props.onClick();
  const again = elements(render("b11", { actionSession: session })).filter((element) => element.type === "button" && element.props?.className === "lp-answer-link");
  assert.equal(again[0].props["aria-disabled"], true);
  assert.equal(again[1].props["aria-disabled"], undefined);
  release({ status: "succeeded", message: "" });
});

test("when the Host does not take openUrl the renderer opens the link itself", () => {
  const opened = [];
  const previous = globalThis.window;
  globalThis.window = { open: (url, target, features) => { opened.push([url, target, features]); return null; } };
  try {
    const session = createActionSession(() => ({ canHandle: () => false, execute() { assert.fail("not taken"); } }), () => {});
    const anchor = elements(render("b11", { actionSession: session })).find((element) => element.type === "a");
    anchor.props.onClick({ preventDefault() {} });
    assert.deepEqual(opened, [["https://example.com/bill", "_blank", "noopener,noreferrer"]]);
    // The link keeps no pending or finished state, so it can be opened again.
    assert.equal(session.records.size, 0);
    const declined = [];
    globalThis.window = { open: (url) => { declined.push(url); return null; } };
    const bad = { ...component("b11"), content: [{ text: "本地文件", action: { functionCall: { call: "openUrl", args: { url: "file:///etc/passwd" } } } }] };
    const badTree = foundationRendererRegistry[bad.component](bad, context({ actionSession: session }));
    // Non-default-openable schemes are not rendered as clickable links when the Host declines them.
    assert.equal(elements(badTree).filter((element) => element.type === "a" || element.type === "button").length, 0);
    assert.deepEqual(declined, []);
  } finally {
    globalThis.window = previous;
  }
});

test("lists draw numbers, then bullets by depth, and task items show a read-only tick", () => {
  assert.equal(render("b3").type, "ol");
  assert.equal(render("b3").props.style.listStyleType, "decimal");
  const nested = foundationRendererRegistry["lp.list"](component("b3.i1.l1"), context({ ancestors: ["b3", "b3.i1"] }));
  assert.equal(nested.props.style.listStyleType, '"◦ "');
  assert.equal(render("b5").props.style.listStyleType, '"• "');
  const mark = (id) => elements(render(id)).find((element) => element.props?.className === "lp-task-mark");
  assert.equal(mark("b5.i1").props["data-checked"], "true");
  assert.equal(mark("b5.i1").props.role, "img");
  assert.equal(mark("b5.i2").props["data-checked"], "false");
});

const cellsOf = (row) => elements(row).filter((element) => element.type === "th" || element.type === "td");

test("every table draws its header, rows, spans and alignment from the fixture", () => {
  for (const [id, expected] of Object.entries(blocks.expect.tables)) {
    const { head, rows } = tableRows(component(id), context());
    assert.deepEqual(head.map((row) => cellsOf(row).map((cell) => textOf(cell.props.children))), expected.header, id);
    assert.deepEqual(rows.map((row) => cellsOf(row).map((cell) => textOf(cell.props.children))), expected.rows, id);
    assert.deepEqual(rows.map((row) => cellsOf(row).map((cell) => cell.props.colSpan ?? 1)), expected.colSpans, id);
    if (expected.rowSpans) {
      assert.deepEqual(rows.map((row) => cellsOf(row).map((cell) => cell.props.rowSpan ?? 1)), expected.rowSpans, id);
    }
    assert.deepEqual(component(id).columns.map((column) => column.align), expected.align, id);
    if (expected.placed) {
      const placed = tablePlacement(tableParts(component(id))).flat().map((cell) => [cell.row, cell.column, cell.rowSpan, cell.colSpan]);
      assert.deepEqual(placed, expected.placed, id);
    }
  }
  // A cell without its own alignment takes its column's; b4's header has no spans.
  assert.deepEqual(cellsOf(tableRows(component("b4"), context()).head[0]).map((cell) => cell.props.style.textAlign),
    blocks.expect.tables.b4.align);
});

test("a section row heads its own row group and footer rows go in the table foot", () => {
  const expected = blocks.expect.tables.b14;
  const { bodies, foot, rows } = tableRows(component("b14"), context());
  assert.equal(bodies.length, expected.sectionRows.length);
  bodies.forEach((body, index) => assert.equal(body[0], rows[expected.sectionRows[index]]));
  for (const index of expected.sectionRows) {
    const [cell] = cellsOf(rows[index]);
    assert.equal(cell.type, "th");
    assert.equal(cell.props.scope, "rowgroup");
    assert.equal(cell.props.colSpan, expected.columns);
    assert.equal(rows[index].props.className, "lp-table-section");
  }
  // Ordinary body cells stay data cells.
  assert.ok(cellsOf(rows[1]).every((cell) => cell.type === "td" && cell.props.scope === undefined));
  assert.equal(foot.length, expected.footerRows);
  assert.deepEqual(foot, rows.slice(rows.length - expected.footerRows));
  assert.equal(foot[0].props.className, "lp-table-footer");
  // Only the cells that end on the last row drop the rule under them.
  const last = rows.flatMap(cellsOf).filter((cell) => cell.props["data-last-row"] === "true");
  assert.deepEqual(last.map((cell) => textOf(cell.props.children)), expected.rows.at(-1));
});

test("a row-spanning cell keeps the rule under it and the header names its columns", () => {
  const { head, rows, bodies, foot } = tableRows(component("b15"), context());
  assert.equal(bodies.length, 1);
  assert.equal(foot.length, 0);
  assert.ok(head.flatMap(cellsOf).every((cell) => cell.type === "th" && cell.props.scope === "col"));
  const [time] = cellsOf(head[0]);
  assert.equal(time.props.rowSpan, 2);
  const standUp = cellsOf(rows[0])[1];
  assert.equal(textOf(standUp.props.children), "晨会");
  assert.equal(standUp.props.rowSpan, 2);
  assert.equal(standUp.props["data-last-row"], undefined);
  // The note row spans what is left of the last row.
  assert.deepEqual(cellsOf(rows[2]).map((cell) => cell.props["data-last-row"]), ["true", "true"]);
});

test("cells that would overlap or run past their group are drawn where the shared rule puts them", () => {
  const table = {
    id: "t", component: "LPTable_Default", columns: [{}, {}, {}],
    header: [[{ content: [{ text: "h" }], rowSpan: 3 }]],
    rows: [
      [{ content: [{ text: "a" }] }, { content: [{ text: "b" }], rowSpan: 9 }, { content: [{ text: "c" }] }],
      [{ content: [{ text: "d" }], colSpan: 3 }, { content: [{ text: "e" }] }, { content: [{ text: "dropped" }] }],
      [{ content: [{ text: "s" }], colSpan: 3 }],
      [{ content: [{ text: "f" }], colSpan: 5 }],
    ],
    sectionRows: [2, 2, 7, -1, 1.5], footerRows: 1,
  };
  const parts = tableParts(table);
  assert.deepEqual(parts.sections, [2]);
  assert.equal(parts.footer, 1);
  // A footer longer than the body takes every row, and leaves no section.
  assert.deepEqual([tableParts({ ...table, footerRows: 9 }).footer, tableParts({ ...table, footerRows: 9 }).sections], [4, []]);
  assert.deepEqual(tablePlacement(parts).map((row) => row.map((cell) => cell && [cell.row, cell.column, cell.rowSpan, cell.colSpan])), [
    [[0, 0, 1, 1]],
    [[1, 0, 1, 1], [1, 1, 2, 1], [1, 2, 1, 1]],
    [[2, 0, 1, 1], [2, 2, 1, 1], null],
    [[3, 0, 1, 3]],
    [[4, 0, 1, 3]],
  ]);
  const { rows } = tableRows(table, context());
  assert.deepEqual(rows.map((row) => cellsOf(row).map((cell) => textOf(cell.props.children))), [["a", "b", "c"], ["d", "e"], ["s"], ["f"]]);
});

test("column widths and placement follow the shared rule for every case", () => {
  for (const item of layout.cases) {
    const got = layoutTableColumns(item.containerWidth, item.columns, item.rows, item.groupStarts);
    assert.deepEqual(got.columnWidths.map((width) => Math.round(width * 100) / 100), item.expect.columnWidths, item.id);
    assert.equal(got.scroll, item.expect.scroll, item.id);
    assert.deepEqual(got.wrapped, item.expect.wrapped, item.id);
    if (item.expect.placed) {
      const placed = placeTableCells(item.columns, item.rows, item.groupStarts).flat().filter(Boolean);
      assert.deepEqual(placed.map((cell) => [cell.row, cell.column, cell.rowSpan, cell.colSpan]), item.expect.placed, item.id);
    }
  }
  // Placement is shared with the native row-height cases too.
  for (const item of layout.rowCases) {
    const placed = placeTableCells(item.columns, item.rows, item.groupStarts).flat().filter(Boolean);
    assert.deepEqual(placed.map((cell) => [cell.row, cell.column, cell.rowSpan, cell.colSpan]), item.expect.placed, item.id);
  }
});

test("code draws one span per token, and plain while streaming", () => {
  const code = component("b7");
  const tokens = codeBody(code);
  assert.equal(tokens.length, blocks.expect.code.b7.tokenCount);
  assert.equal(tokens.map((token) => token.props.children).join(""), blocks.expect.code.b7.text);
  assert.equal(codeBody({ ...code, streaming: true }), code.code);
});

const svgOf = (tree) => elements(tree).find((element) => element.type === "svg");
const glyphs = state.dataModel.answer.glyphs;

test("a typeset formula is an SVG filled with the text colour, named by its TeX", () => {
  const tree = render("b8");
  const geometry = component("b8").geometry;
  const formula = tree.props.children;
  assert.equal(tree.props["data-typeset"], "true");
  assert.equal(formula.props.role, "img");
  assert.equal(formula.props["aria-label"], blocks.expect.math.b8.tex);
  const svg = svgOf(tree);
  const total = geometry.height + geometry.depth;
  assert.equal(svg.props.fill, "currentColor");
  assert.equal(svg.props["aria-hidden"], "true");
  // Sized in em, so it scales with the font size; the viewBox is the box in em.
  assert.equal(svg.props.width, `${geometry.width}em`);
  assert.equal(svg.props.height, `${total}em`);
  assert.equal(svg.props.viewBox, `0 0 ${geometry.width} ${total}`);
  // Ink past the declared box is never clipped by the SVG; the formula's own box keeps room for it.
  assert.equal(svg.props.style.overflow, "visible");
  assert.equal(svg.props.style.display, "block");
  const paths = svg.props.children;
  const elementsOf = geometry.paths.split("|");
  assert.equal(paths.length, elementsOf.length);
  elementsOf.forEach((element, index) => {
    if (element.startsWith("f ")) {
      assert.equal(paths[index].props.d, element.slice(2));
      assert.equal(paths[index].props.transform, undefined);
    } else {
      const [, id, x, y, scale] = element.split(" ");
      assert.equal(paths[index].props.d, glyphs[id].slice(2));
      assert.equal(paths[index].props.transform, scale ? `translate(${x} ${y}) scale(${scale})` : `translate(${x} ${y})`);
    }
  });
});

test("an inline formula sits on the baseline and keeps room above and below its box", () => {
  const tree = render("b12");
  const formulas = elements(tree).filter((element) => element.props?.role === "img");
  assert.deepEqual(formulas.map((element) => element.props["aria-label"]), blocks.expect.inlineMath.b12);
  const spans = component("b12").content.filter((span) => span.math);
  formulas.forEach((formula, index) => {
    const { depth } = spans[index].math.geometry;
    const style = formula.props.style;
    // A box that scrolls sits on the line by its bottom edge; moving it down by depth + the room
    // below puts the formula's baseline (y = height) on the text's.
    assert.equal(style.padding, "0.12em 0.15em");
    assert.equal(style.margin, "0 -0.15em");
    assert.equal(style.verticalAlign, `${-(depth + 0.12)}em`);
    assert.equal(style.fontSize, "1.21em");
    // Never wider than its line: a longer formula scrolls inside its own box.
    assert.equal(style.display, "inline-block");
    assert.equal(style.maxWidth, "100%");
    assert.equal(style.overflowX, "auto");
    assert.equal(typeof (formula.props.ref ?? formula.ref), "function");
  });
  // The words around the formulas are text; the formulas' sources are not drawn as text.
  assert.equal(textOf(tree), "月利率 ， 是还款月数。");
});

test("a formula in a link is underlined below its ink, like the link's words", () => {
  const link = { functionCall: { call: "openUrl", args: { url: "https://example.test/reference" } } };
  const [short, deep] = component("b12").content.filter((span) => span.math).map((span) => span.math);
  const wide = { tex: "w", geometry: { ...deep.geometry, width: 40 } };
  const paragraph = { id: "links", component: "LPRichText_Default", role: "body", content: [
    { text: "公式 ", action: link }, { text: "$n$", math: short, action: link }, { text: "，" },
    { text: "$r$", math: deep, action: link }, { text: "，" }, { text: "$w$", math: wide, action: link }, { text: "，" },
    { text: "$r$", math: deep },
  ] };
  const tree = foundationRendererRegistry[paragraph.component](paragraph, context());
  const formulas = elements(tree).filter((element) => element.props?.role === "img");
  assert.equal(formulas.length, 4);
  const underlineOf = (formula) => elements(formula).find((element) => element.type === "rect");
  formulas.slice(0, 3).forEach((formula, index) => {
    const { geometry } = [short, deep, wide][index];
    const bar = underlineOf(formula);
    assert.ok(bar, `formula ${index} is underlined`);
    assert.equal(bar.props.className, "lp-math-underline");
    // As wide as the formula (and so as the content a wide one scrolls), filled with the link colour.
    assert.equal(bar.props.x, 0);
    assert.equal(bar.props.width, geometry.width);
    assert.equal(svgOf(formula).props.fill, "currentColor");
    // Below the ink's depth and below the text's descent, with a gap.
    const below = bar.props.y - geometry.height;
    assert.ok(below >= geometry.depth + MATH_LINK_UNDERLINE_GAP_EM - 1e-9);
    assert.ok(below >= MATH_LINK_UNDERLINE_DESCENT_EM + MATH_LINK_UNDERLINE_GAP_EM - 1e-9);
    assert.equal(bar.props.height, MATH_LINK_UNDERLINE_THICKNESS_EM);
    // The formula's box reaches below the underline, so it is neither clipped nor run into the next line,
    // and still puts the formula's baseline on the text's.
    const style = formula.props.style;
    const bottom = -parseFloat(style.verticalAlign);
    assert.ok(bottom >= below + bar.props.height - 1e-9, `${bottom} below ${below}`);
    const [top, side, under = top] = style.padding.split(" ").map((part) => parseFloat(part));
    assert.deepEqual([top, side], [0.12, 0.15]);
    assert.ok(Math.abs(under - (bottom - geometry.depth)) < 1e-9, `${under} under the depth`);
  });
  // A formula outside a link has no underline.
  assert.equal(underlineOf(formulas[3]), undefined);
});

test("a formula that scrolls can be reached by keyboard, and one that fits is not a tab stop", () => {
  const node = (scrollWidth, clientWidth) => ({
    scrollWidth, clientWidth, tabIndex: -1, removed: false,
    removeAttribute(name) { if (name === "tabindex") { this.removed = true; this.tabIndex = -1; } },
  });
  const wide = node(649, 296);
  syncScrollable(wide);
  assert.equal(wide.tabIndex, 0);
  const fits = node(120, 120);
  syncScrollable(fits);
  assert.equal(fits.removed, true);
  // Once it fits again (a wider window), it leaves the tab order.
  wide.clientWidth = 700;
  syncScrollable(wide);
  assert.equal(wide.removed, true);
});

test("a formula without its outlines, or with a malformed one, shows its TeX source", () => {
  const b8 = component("b8");
  const bare = { ...state, dataModel: {} };
  const shown = (entry, model = state) =>
    foundationRendererRegistry[entry.component](entry, { ...context(), state: model });
  for (const [entry, model] of [
    [b8, bare],
    [{ ...b8, geometry: undefined }, state],
    [{ ...b8, geometry: { ...b8.geometry, paths: "f M 0 0 L 1 0 Q 1 1 Z" } }, state],
    [{ ...b8, geometry: { ...b8.geometry, paths: '<path d="M0 0"/>' } }, state],
    [{ ...b8, geometry: { ...b8.geometry, width: Number.NaN } }, state],
  ]) {
    const tree = shown(entry, model);
    assert.equal(tree.props.role, "math");
    assert.equal(tree.props["aria-label"], blocks.expect.math.b8.tex);
    assert.equal(textOf(tree), blocks.expect.math.b8.tex);
  }
  const b12 = component("b12");
  const tree = foundationRendererRegistry[b12.component](b12, { ...context(), state: bare });
  assert.equal(textOf(tree), blocks.expect.richText.b12.text);
});

test("a whole answer says it is streaming from the empty root until the last message", () => {
  let current = applyMessages(createEmptyA2uiState(), [streamingFixture.create]);
  assert.equal(surfaceIsStreaming(current), true);
  for (const step of streamingFixture.steps) {
    current = applyMessages(current, [step.message]);
    assert.equal(surfaceIsStreaming(current), step.expect.answerState === "streaming", JSON.stringify(step.expect));
    for (const id of step.expect.rootChildren) assert.ok(current.components[id], id);
    const open = Object.values(current.components).filter((entry) => entry.streaming === true).map((entry) => entry.id);
    assert.deepEqual(open.sort(), [...step.expect.streaming].sort());
  }
});

test("the scatter chart draws every point the fixture lists, on the axes it names", () => {
  for (const [id, expected] of Object.entries(blocks.expect.charts)) {
    const props = component(id);
    assert.equal(props.component, expected.component, id);
    const figure = render(id);
    assert.equal(figure.type, "figure", id);
    assert.equal(figure.props["aria-label"], expected.accessibilityLabel, id);
    const marks = elements(figure).filter((element) => /\blp-scatter-mark\b/.test(element.props?.className ?? ""));
    assert.equal(marks.length, expected.points, id);
    const rows = props.items.path.split("/").slice(1).reduce((value, key) => value[key], state.dataModel);
    const model = readScatterChart(rows, props);
    assert.deepEqual(model.series.map((entry) => entry.label), expected.series, id);
    assert.deepEqual(model.x.ticks, expected.xTicks, id);
    assert.deepEqual(model.y.ticks, expected.yTicks, id);
    const table = scatterTable(model, props.xAxisLabel, props.unit);
    assert.deepEqual(table.columns, expected.tableColumns, id);
    assert.deepEqual(table.rows.map((row) => [row.label, ...row.cells]), expected.tableRows, id);
  }
});
