import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { rendererRegistry as foundationRendererRegistry } from "../dist/internal/dsh.js";

// The renderers return plain React elements, so their output can be inspected
// without a DOM. Compose (`StaticDisplayValues.kt`) and SwiftUI
// (`StaticDisplayValues.swift`) carry the same rules and their own tests.
const context = (data = {}) => ({ binding: { dataModel: data, itemPointer: null }, valueFunctions: undefined });

/** Depth-first list of every React element under `node`; components are not expanded (hooks need a renderer). */
function elements(node) {
  if (node === null || node === undefined || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}
const byClass = (tree, name) => elements(tree).filter((element) => String(element.props?.className ?? "").split(" ").includes(name));
const textOf = (element) => [element.props.children].flat().join("");

const valueTextOf = (tree) => textOf(byClass(tree, "lp-progress-meter-value")[0].props.children);

test("a stat exposes its label, value, and unit as one named group", () => {
  const tree = foundationRendererRegistry["lp.stat"]({ id: "temperature", component: "lp.stat", label: "Current temperature", value: 19, unit: "℃" }, context());
  assert.equal(tree.props.role, "group");
  assert.equal(tree.props["aria-label"], "Current temperature 19 ℃");
});

test("runtime failures retain one precise reason while amounts keep their placeholders", () => {
  // Host data with a zero divisor produces the failure the stat renders.
  const failing = { call: "divide", args: { left: {path:"/data/one"}, right: {path:"/data/zero"} } };
  const withLocale = (locale) => ({
    binding: { dataModel: {data:{one:1,zero:0}}, itemPointer: null },
    valueFunctions: undefined,
    state: { rendererHints: { locale } },
  });
  const render = (label, locale) => foundationRendererRegistry["lp.stat"](
    { id: "total", component: "lp.stat", label, value: failing },
    withLocale(locale),
  );

  for (const [locale, unavailable] of [["zh-CN", "不可用"], ["en", "unavailable"]]) {
    const tree = render("总价", locale);
    // The reason is not repeated inside the amount; a neutral marker keeps its place.
    assert.equal(textOf(byClass(tree, "lp-stat")[0].props.children[0]), "—");
    assert.equal(tree.props["aria-label"], `总价 ${unavailable}`);
    assert.equal(tree.props["data-calculation-error"], "true");
    // Dependent amounts share one announcement phrase, so a live region reports it once.
    assert.match(tree.props["data-calculation-announcement"], /除数不能为 0|divisor cannot be zero/u);
    assert.equal(tree.props["data-calculation-failure"], tree.props["data-calculation-announcement"]);
  }
  const phrases = ["原价", "优惠", "总价"].map((label) => render(label, "zh-CN").props["data-calculation-announcement"]);
  assert.equal(new Set(phrases).size, 1, "every failed amount announces the same phrase");
  assert.equal(byClass(render("总价", "zh-CN"), "lp-field-error").length, 0, "the marker is not red error text");
});

test("an unlabelled progress bar is named Progress, and bar puts the value on the label line", () => {
  const render = foundationRendererRegistry["lp.progress"];
  const bar = render({ id: "p", component: "lp.progress", value: 3, total: 5, variant: "bar" }, context());
  assert.equal(bar.props.role, "progressbar");
  assert.equal(bar.props["aria-label"], "Progress");
  assert.equal(bar.props["aria-valuenow"], 3);
  assert.equal(bar.props["aria-valuemax"], 5);
  assert.equal(bar.props["aria-valuetext"], "60%");
  const [head] = byClass(bar, "lp-progress-meter-head");
  assert.equal(textOf(byClass(head, "lp-progress-meter-label")[0]), "Progress");
  assert.equal(valueTextOf(head), "60%");
});

test("compact keeps the label on its own line and puts the value after the track", () => {
  const render = foundationRendererRegistry["lp.progress"];
  const compact = render({ id: "p", component: "lp.progress", value: 3, total: 5, label: "Setup steps done", variant: "compact" }, context());
  assert.equal(compact.props["aria-label"], "Setup steps done");
  assert.equal(compact.props["aria-valuetext"], "60%");
  assert.match(compact.props.className, /\bcompact\b/);
  assert.equal(byClass(compact, "lp-progress-meter-head").length, 0);
  assert.equal(textOf(byClass(compact, "lp-progress-meter-label")[0]), "Setup steps done");
  const [row] = byClass(compact, "lp-progress-meter-row");
  assert.deepEqual([row.props.children].flat().map((element) => element.props.className),
    ["lp-progress-meter-track", "lp-caption lp-progress-meter-value"]);
  assert.equal(valueTextOf(row), "60%");
});

test("the visible label and value are hidden from assistive technology so they are read once", () => {
  const render = foundationRendererRegistry["lp.progress"];
  for (const variant of ["bar", "compact"]) {
    const tree = render({ id: "p", component: "lp.progress", value: 1, total: 4, label: "Uploads", variant }, context());
    for (const name of ["lp-progress-meter-label", "lp-progress-meter-value", "lp-progress-meter-track"]) {
      assert.equal(byClass(tree, name)[0].props["aria-hidden"], "true", `${variant} ${name}`);
    }
  }
});

test("the drawn percentage rounds down, so an unfinished task never reads 100%", () => {
  const render = foundationRendererRegistry["lp.progress"];
  const percent = (value, total) => render({ id: "p", component: "lp.progress", value, total, label: "x", variant: "bar" }, context())
    .props["aria-valuetext"];
  // Compose (StaticDisplayValuesTest) and SwiftUI (StaticDisplayValuesTests) run the same table.
  for (const [value, total, expected] of [[3, 5, "60%"], [2, 3, "66%"], [29, 100, "29%"], [199, 200, "99%"], [7, 5, "100%"], [-1, 5, "0%"], [0.29, 1, "29%"], [1, 0.5, "100%"]]) {
    assert.equal(percent(value, total), expected, `${value} of ${total}`);
  }
});

test("an image caption is drawn under the image in the caption role", () => {
  const render = foundationRendererRegistry["lp.image"];
  const data = { photo: { url: "https://images.example.com/tram.jpg", alt: "A tram" } };
  const plain = render({ id: "i", component: "lp.image", source: { path: "/photo" }, alt: "Tram", ratio: "portrait" }, context(data));
  assert.equal(elements(plain).some((element) => element.type === "figcaption"), false);

  const captioned = render({ id: "i", component: "lp.image", source: { path: "/photo" }, alt: "Tram", caption: { path: "/note" }, ratio: "feature" }, context({ ...data, note: "Line 28, Lisbon" }));
  assert.equal(captioned.type, "figure");
  const [caption] = elements(captioned).filter((element) => element.type === "figcaption");
  assert.equal(caption.props.className, "lp-caption");
  assert.equal(textOf(caption), "Line 28, Lisbon");
});

test("image ratios are the values the native renderers copy", async () => {
  const source = await readFile(new URL("../src/core/CoreMedia.tsx", import.meta.url), "utf8");
  assert.match(source, /wide: "16 \/ 9", feature: "3 \/ 2", square: "1 \/ 1", portrait: "4 \/ 5"/);
});

test("every lp.icon tone has a colour except default, which follows the surrounding text", async () => {
  const css = await readFile(new URL("../src/styles/renderer.css", import.meta.url), "utf8");
  for (const [tone, token] of [["muted", "--muted"], ["accent", "--accent"], ["info", "--tone-info-text"], ["positive", "--tone-success-text"], ["warning", "--tone-warning-text"], ["danger", "--tone-danger-text"]]) {
    assert.match(css, new RegExp(`\\.lp-icon-slot\\[data-tone="${tone}"\\] \\{ color: var\\(${token}\\); \\}`), `${tone} has no colour`);
  }
  assert.doesNotMatch(css, /data-tone="default"/);
});

test("a dark surface lightens tone words and icons, and a chip stays a light pill", async () => {
  const css = await readFile(new URL("../src/styles/renderer.css", import.meta.url), "utf8");
  const count = (text) => css.split(text).length - 1;
  // The visual contract's dark column, declared for mode="dark" and again for system mode on a dark device.
  for (const declaration of [
    "--tone-info-text: #a8c7fa;", "--tone-success-text: #8fd6b0;", "--tone-warning-text: #f6bd72;", "--tone-danger-text: #ffb4ab;",
    "--tone-danger-hover-bg: color-mix(in srgb, var(--tone-danger-text) 12%, transparent);",
  ]) assert.equal(count(declaration), 2, declaration);
  // Pill colours are declared once, for every mode, and a toned chip draws with them.
  for (const [tone, name] of [["info", "info"], ["positive", "success"], ["warning", "warning"], ["danger", "danger"]]) {
    for (const part of ["fg", "bg", "border"]) assert.equal(count(`--tone-${name}-${part}:`), 1, `--tone-${name}-${part}`);
    assert.match(css, new RegExp(`\\.lp-chip\\.${tone} \\{ color: var\\(--tone-${name}-fg\\); border-color: var\\(--tone-${name}-border\\); background: var\\(--tone-${name}-bg\\); \\}`), `${tone} chip`);
  }
  // Words on the surface: the danger button, its hover background, and field errors.
  assert.match(css, /\.lp-btn\.danger \{[^}]*color: var\(--tone-danger-text\);/);
  assert.match(css, /\.lp-btn\.danger:hover \{ background: var\(--tone-danger-hover-bg\); \}/);
  assert.match(css, /\.lp-field-error \{ color: var\(--tone-danger-text\);/);
});
