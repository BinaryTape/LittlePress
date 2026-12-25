// Composed list rows: a repeated row whose template is not lp.list-row (a model-composed
// `ui-list` row). The layout itself is CSS, measured in a browser by the screenshot comparison
// described in docs/architecture/renderer-visual-contract.md; these tests hold what decides it:
// which stacks carry the composed-row attributes, the CSS rules keyed on them, the button
// description, and the action identity. Compose and SwiftUI carry the same rules and tests.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { rendererCapabilities } from "../dist/index.js";
import { foundationRendererRegistry as registry, renderChildren } from "../dist/core/runtime.js";
import { createActionSession } from "../src/controls/actionDispatch.ts";
import { actionHandler } from "../src/core/context.ts";

const stays = [
  { id: "hanami", name: "Hanami Machiya Inn", price: 212, image: "https://littlepress.ai/samples/images/hotel-1.webp" },
  { id: "karasuma", name: "Karasuma Glass Hotel", price: 168, image: "https://littlepress.ai/samples/images/hotel-2.webp" },
];

/** Depth-first list of every React element under `node`; components are not expanded. */
function elements(node) {
  if (node === null || node === undefined || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}

function context(components, { hints = {}, itemPointer = null, composedRow } = {}) {
  return {
    state: { surfaceId: "rows", components: Object.fromEntries(components.map((c) => [c.id, c])), rendererHints: hints },
    registry, binding: { dataModel: { data: { stays } }, itemPointer }, ancestors: [], depth: 0,
    layout: "flow", composedRow, onAction() {},
  };
}

const list = (template) => ({ id: "list", component: "LPStack_Default", axis: "vertical", gap: "sm", align: "stretch", justify: "start", wrap: false, children: { componentId: template, path: "/data/stays" } });
const row = (id, children, extra = {}) => ({ id, component: "LPStack_Default", axis: "horizontal", gap: "sm", align: "center", justify: "start", wrap: false, children, ...extra });
const name = { id: "name", component: "LPText_Default", role: "heading", text: { path: "name" } };
const price = { id: "price", component: "LPStat_Default", value: { path: "price" }, label: "per night" };
const photo = { id: "photo", component: "LPImage_Default", source: { path: "image" }, alt: { path: "name" }, ratio: "square" };
const view = {
  id: "view", component: "LPButton_Default", label: "View", intent: "ink",
  accessibility: { description: { path: "name" } },
  tapAction: { event: { name: "stay.view", context: { id: { path: "id" }, _littlepress: { handler: "host", risk: "low", loadingBehavior: "component", invokesModel: false } } } },
};
const stack = (component, ctx) => registry["lp.stack"](component, ctx);

test("the rows of a non-list-row template are composed rows; a list-row template's are not", () => {
  const composed = [list("row"), row("row", ["photo", "name", "price"]), photo, name, price];
  const repeated = renderChildren(list("row"), context(composed));
  assert.equal(repeated.length, 2);
  assert.ok(repeated.every((element) => element.props.context.composedRow === true));
  assert.deepEqual(repeated.map((element) => element.props.context.binding.itemPointer), ["/data/stays/0", "/data/stays/1"]);
  const listRow = { id: "item", component: "LPListRow_Default", itemId: { path: "id" }, title: { path: "name" } };
  assert.ok(renderChildren(list("item"), context([list("item"), listRow])).every((element) => element.props.context.composedRow === false));
});

test("a horizontal stack in a composed row with text in it splits; an ordinary one keeps today's layout", () => {
  const components = [row("row", ["photo", "name", "price"]), photo, name, price];
  const inside = stack(components[0], context(components, { itemPointer: "/data/stays/0", composedRow: true }));
  assert.equal(inside.props["data-composed-row"], "true");
  assert.equal(inside.props["data-row-split"], "true");
  const outside = stack(components[0], context(components));
  assert.equal(outside.props["data-composed-row"], undefined);
  assert.equal(outside.props["data-row-split"], undefined);
  // Without a text part there is nothing to share the width with.
  const chipsOnly = [row("chips", ["price"]), price];
  assert.equal(stack(chipsOnly[0], context(chipsOnly, { composedRow: true })).props["data-row-split"], undefined);
  // R2b: text parts alone flow and wrap instead of splitting in equal halves.
  const area = { id: "area", component: "LPMetaRow_Default", text: { path: "name" } };
  const textOnly = [row("details", ["area", "name"]), area, name];
  const flowing = stack(textOnly[0], context(textOnly, { composedRow: true }));
  assert.equal(flowing.props["data-row-split"], undefined);
  assert.equal(flowing.props["data-row-flow"], "true");
  assert.equal(stack(textOnly[0], context(textOnly)).props["data-row-flow"], undefined);
});

test("plain composed rows are separated; card rows and dividers turned off are not", () => {
  const plain = [list("row"), row("row", ["name"]), name];
  assert.equal(stack(plain[0], context(plain)).props["data-row-dividers"], "true");
  assert.equal(stack(plain[0], context(plain, { hints: { itemDividers: "none" } })).props["data-row-dividers"], undefined);
  const card = { id: "card", component: "LPCard_Default", tone: "default", padding: "compact", children: ["name"] };
  assert.equal(stack(list("card"), context([list("card"), card, name])).props["data-row-dividers"], undefined);
  const listRow = { id: "item", component: "LPListRow_Default", itemId: { path: "id" }, title: { path: "name" } };
  assert.equal(stack(list("item"), context([list("item"), listRow])).props["data-row-dividers"], undefined);
});

test("a row button says which item it acts on", () => {
  const button = registry["lp.button"](view, context([view], { itemPointer: "/data/stays/1", composedRow: true }));
  const hidden = elements(button).filter((element) => element.props?.className === "lp-visually-hidden");
  assert.equal(hidden.length, 1);
  assert.equal([hidden[0].props.children].flat().join(""), ", Karasuma Glass Hotel");
  // Like every rule here, it applies only inside a composed row.
  const outside = registry["lp.button"](view, context([view], { itemPointer: "/data/stays/1" }));
  assert.equal(elements(outside).filter((element) => element.props?.className === "lp-visually-hidden").length, 0);
});

test("the CSS rules are keyed on the composed-row attributes only", async () => {
  const css = await readFile(new URL("../src/styles/renderer.css", import.meta.url), "utf8");
  const rules = css.slice(css.indexOf("/* Composed list rows"), css.indexOf(".a2ui-surface .lp-avatar {"));
  const selectors = rules.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map((rule) => rule.split("{")[0].trim()).filter(Boolean);
  assert.ok(selectors.length >= 5);
  for (const selector of selectors) {
    if (selector.startsWith("@") || selector === "to") continue;
    for (const part of selector.split(/,\s*(?![^(]*\))/)) {
      assert.match(part, /data-row-split="true"|data-row-flow="true"|data-composed-row="true"|data-row-dividers="true"|data-row-tap="true"|data-title-row="true"|lp-row-tap-trailing/, part);
    }
  }
  assert.match(rules, /width: 56px;\s*height: 56px;/);
});

test("a composed row's action state follows its item, not its position", () => {
  const session = createActionSession(() => ({ canHandle: () => true, execute: () => new Promise(() => {}) }), () => {});
  const at = (index, composedRow = true) => ({
    ...context([view], { itemPointer: `/data/stays/${index}`, composedRow }), actionSession: session,
  });
  actionHandler(view.tapAction, view, at(0))();
  assert.equal(actionHandler(view.tapAction, view, at(0)).pending, true);
  assert.equal(actionHandler(view.tapAction, view, at(1)).pending, false, "the other item is not busy");
  // After a refresh reverses the rows, the pending state is on the same stay at its new position.
  stays.reverse();
  try {
    assert.equal(actionHandler(view.tapAction, view, at(1)).pending, true);
    assert.equal(actionHandler(view.tapAction, view, at(0)).pending, false);
  } finally {
    stays.reverse();
  }
  // Outside a composed row the state is keyed as before: by component and declared item.
  const plain = createActionSession(() => ({ canHandle: () => true, execute: () => new Promise(() => {}) }), () => {});
  const outside = (index) => ({ ...at(index, false), actionSession: plain });
  actionHandler(view.tapAction, view, outside(0))();
  assert.equal(actionHandler(view.tapAction, view, outside(1)).pending, true);
});

test("the Web renderer declares list-row-thumbnail", () => {
  assert.ok(rendererCapabilities.includes("list-row-thumbnail"));
});


test("a composed row's root with tapAction is one button named by its own text", () => {
  const tapAction = view.tapAction;
  const rowRoot = { ...row("row", ["name", "price"]), tapAction };
  const components = [rowRoot, name, price];
  const at = (extra = {}) => ({ ...context(components, { itemPointer: "/data/stays/0", composedRow: true }), composedRowRoot: "row", ...extra });
  const element = stack(rowRoot, at());
  assert.equal(element.props.role, "button");
  assert.equal(element.props.tabIndex, 0);
  assert.equal(element.props["aria-label"], undefined, "the row's own text names it");
  assert.ok(elements(element).some((child) => child.props?.className === "lp-row-tap-trailing"), "a chevron ends the row");
  // Only the root of a composed row: not a nested stack, not a stack outside a list.
  assert.equal(stack(rowRoot, at({ composedRowRoot: "other" })).props.role, undefined);
  assert.equal(stack(rowRoot, context(components)).props.role, undefined);
  // A card root works the same way.
  const card = { id: "card", component: "LPCard_Default", tone: "default", padding: "compact", children: ["name"], tapAction };
  const section = registry["lp.card"](card, { ...context([card, name], { itemPointer: "/data/stays/0", composedRow: true }), composedRowRoot: "card" });
  assert.equal(section.props.role, "button");
});

test("Enter and Space activate a tappable row; Space does not scroll; a running row is busy", () => {
  const session = createActionSession(() => ({ canHandle: () => true, execute: () => new Promise(() => {}) }), () => {});
  const rowRoot = { ...row("row", ["name"]), tapAction: view.tapAction };
  const at = (index) => ({ ...context([rowRoot, name], { itemPointer: `/data/stays/${index}`, composedRow: true }), composedRowRoot: "row", actionSession: session });
  let prevented = 0;
  stack(rowRoot, at(0)).props.onKeyDown({ key: " ", preventDefault: () => { prevented += 1; } });
  assert.equal(prevented, 1);
  const busy = stack(rowRoot, at(0));
  assert.equal(busy.props["aria-busy"], true);
  assert.ok(elements(busy).some((child) => child.props?.name === "loader-circle"), "the chevron turns into a spinner");
  // Only the tapped row's item is running.
  assert.equal(stack(rowRoot, at(1)).props["aria-busy"], undefined);
  stack(rowRoot, at(1)).props.onKeyDown({ key: "Enter", preventDefault() {} });
  assert.equal(stack(rowRoot, at(1)).props["aria-busy"], true);
  // Other keys do nothing.
  let other = 0;
  stack(rowRoot, at(1)).props.onKeyDown({ key: "a", preventDefault: () => { other += 1; } });
  assert.equal(other, 0);
});

test("the Web renderer declares list-row-tap", () => {
  assert.ok(rendererCapabilities.includes("list-row-tap"));
});


test("in a composed row words stay whole and the text side never shrinks below its longest word", async () => {
  const css = await readFile(new URL("../src/styles/renderer.css", import.meta.url), "utf8");
  assert.match(css, /\.lp-stack\[data-composed-row="true"\] :is\([^)]*\.lp-meta[^)]*\) \{\s*overflow-wrap: break-word;/);
  assert.match(css, /\.lp-stack\[data-row-split="true"\] \{ flex-wrap: wrap; \}/);
  assert.match(css, /flex: 1 1 0;\s*min-width: auto;\s*max-width: 100%;/);
});

test("a word wider than the whole row breaks instead of pushing the row out of the card", async () => {
  // The automatic minimum width of a flex item is its min-content width capped by its max width, so
  // only a word longer than the row is broken. Measured in a browser at 320 px by the Playground's
  // composed-rows-long-word spec.
  const css = await readFile(new URL("../src/styles/renderer.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /data-row-split="true"\] > :is\([^)]*\) \{[^}]*min-width: min-content/);
  assert.match(css, /\.lp-stack\[data-row-flow="true"\] > \* \{ flex: 0 1 auto; max-width: 100%; \}/);
});

test("a tappable row's Working is announced but not drawn; its failure stays visible", async () => {
  const source = await readFile(new URL("../src/controls/ActionFeedback.tsx", import.meta.url), "utf8");
  assert.match(source, /const announceOnly = pending && rowTap;/);
  assert.match(source, /hidden \|\| announceOnly \? "lp-visually-hidden"/);
});


test("a list row draws only what the catalog declares: no value", () => {
  const item = { id: "item", component: "LPListRow_Default", itemId: "a", title: "Title", value: "Undeclared" };
  const html = JSON.stringify(elements(registry["lp.list-row"](item, context([item]))).map((element) => element.props?.children));
  assert.ok(!html.includes("Undeclared"));
});

test("R8: a composed row's title beside a stat is a title row; nothing else is", () => {
  const at = (components) => context(components, { itemPointer: "/data/stays/0", composedRow: true });
  const titleRow = row("head", ["name", "price"], { justify: "between", wrap: true });
  assert.equal(stack(titleRow, at([titleRow, name, price])).props["data-title-row"], "true");
  const titleRole = { ...name, id: "title", role: "title" };
  const withTitle = row("head", ["title", "price"]);
  assert.equal(stack(withTitle, at([withTitle, titleRole, price])).props["data-title-row"], "true");
  // Not a title row: outside a composed row, a vertical stack, no title beside the stat, no stat.
  assert.equal(stack(titleRow, context([titleRow, name, price])).props["data-title-row"], undefined);
  const column = { ...titleRow, axis: "vertical" };
  assert.equal(stack(column, at([column, name, price])).props["data-title-row"], undefined);
  const body = { ...name, id: "body", role: "body" };
  const noTitle = row("head", ["body", "price"]);
  assert.equal(stack(noTitle, at([noTitle, body, price])).props["data-title-row"], undefined);
  const noStat = row("head", ["name", "photo"]);
  assert.equal(stack(noStat, at([noStat, name, photo])).props["data-title-row"], undefined);
});

test("R8 CSS: a title-row stat is one line at the title's size and wraps instead of clipping", async () => {
  const css = await readFile(new URL("../src/styles/renderer.css", import.meta.url), "utf8");
  assert.match(css, /\[data-title-row="true"\] > \.lp-stat \{\s*display: flex;\s*flex-wrap: wrap;\s*align-items: baseline;/);
  assert.match(css, /\[data-title-row="true"\] > \.lp-stat strong \{ font: var\(--heading\); white-space: nowrap; \}/);
});

test("every stat keeps a space between its value and unit, and its accessible text is unchanged", () => {
  const ctx = context([price], { itemPointer: "/data/stays/0" });
  const element = registry["lp.stat"]({ ...price, unit: "USD" }, ctx);
  const group = elements(element).find((node) => node.props?.role === "group");
  assert.equal(group.props["aria-label"], "per night 212 USD");
  const first = elements(group.props.children)[0];
  const parts = elements(first.props.children).map((node) => node.type === "strong" ? "value" : node.type === "span" ? "unit" : node.props?.children);
  assert.ok(JSON.stringify(first.props.children).includes('" "'), "a space between value and unit");
  assert.ok(parts.includes("value") && parts.includes("unit"));
});

test("a symbol unit follows its value without a space", () => {
  const ctx = context([price], { itemPointer: "/data/stays/0" });
  for (const unit of ["%", "°C", "×"]) {
    const group = elements(registry["lp.stat"]({ ...price, unit }, ctx)).find((node) => node.props?.role === "group");
    const first = elements(group.props.children)[0];
    assert.ok(!JSON.stringify(first.props.children).includes('" "'), `no space before ${unit}`);
  }
});

test("a horizontal stack of buttons alone is a button row; mixed, nested, composed and vertical stacks are not", () => {
  const button = (id, extra = {}) => ({ ...view, id, accessibility: undefined, ...extra });
  const save = { id: "save", component: "LPDownload_Default", label: "Save" };
  const label = { id: "label", component: "LPText_Default", role: "body", text: "Total" };
  const isRow = (component, others, options = {}) => {
    const ctx = context([component, ...others], options);
    return stack(component, { ...ctx, ancestors: options.ancestors ?? [] }).props["data-button-row"] === "true";
  };
  const buttons = [button("a"), button("b"), save];
  assert.equal(isRow(row("r", ["a", "b", "save"]), buttons), true);
  assert.equal(isRow(row("r", ["a"]), buttons), true);
  assert.equal(isRow(row("r", ["label", "a"]), [label, ...buttons]), false);
  // A hidden child is not drawn, so it does not decide.
  assert.equal(isRow(row("r", ["label", "a"]), [{ ...label, visible: false }, ...buttons]), true);
  assert.equal(isRow(row("r", []), []), false);
  assert.equal(isRow(row("r", ["a", "b"], { axis: "vertical" }), buttons), false);
  assert.equal(isRow(row("r", ["a", "b"]), buttons, { composedRow: true }), false);
  // Inside another row the outer row keeps its layout; a vertical parent does not matter.
  const outer = row("outer", ["label", "r"]);
  assert.equal(isRow(row("r", ["a", "b"]), [outer, label, ...buttons], { ancestors: ["outer"] }), false);
  assert.equal(isRow(row("r", ["a", "b"]), [{ ...outer, axis: "vertical" }, label, ...buttons], { ancestors: ["outer"] }), true);
});

test("a button row stacks by the width of the widget, not of a grid inside it", async () => {
  const styles = await readFile(new URL("../src/styles/styles.css", import.meta.url), "utf8");
  assert.match(styles, /\[data-surface-type="chat_widget"\] \{\s*container: lp-surface \/ inline-size;/);
  const query = styles.slice(styles.indexOf("@container lp-surface (max-width: 340px)"));
  assert.match(query, /^@container lp-surface \(max-width: 340px\) \{\s*\.a2ui-surface \.lp-stack\[data-button-row="true"\] \{ flex-flow: column nowrap; align-items: stretch; \}\s*\.a2ui-surface \.lp-stack\[data-button-row="true"\] \.lp-btn \{ width: 100%; \}/);
});
