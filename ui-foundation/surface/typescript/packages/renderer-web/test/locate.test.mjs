import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { readA2uiSurfaceStateFromMessages } from "../dist/index.js";
import { Surface as A2uiSurface, rendererRegistry as foundationRendererRegistry } from "../dist/internal/dsh.js";
import { childContext } from "../dist/core/context.js";
import { componentAnchorId, locateComponentIn, surfaceAnchorPrefix } from "../src/report/locate.ts";

// There is no DOM here: headings are inspected as React elements, and the locate step
// runs against small fake elements that record what was done to them.

const heading = (id, text, role = "title") => ({ id, component: "LPText_Default", role, text });
const context = (anchorPrefix, components = {}) => ({
  state: { surfaceId: "report.test", components },
  registry: foundationRendererRegistry,
  binding: { dataModel: {}, itemPointer: null },
  onAction() {},
  layout: "flow",
  depth: 0,
  ancestors: [],
  anchorPrefix,
});
const renderText = (component, ctx) => foundationRendererRegistry.LPText_Default(component, ctx);

function fakeElement(id, { focusable = false } = {}) {
  const attributes = new Map([["id", id]]);
  const calls = [];
  return {
    calls,
    attributes,
    get tabIndex() {
      if (attributes.has("tabindex")) return Number(attributes.get("tabindex"));
      return focusable ? 0 : -1;
    },
    hasAttribute: (name) => attributes.has(name),
    setAttribute: (name, value) => { attributes.set(name, value); calls.push(["setAttribute", name, value]); },
    scrollIntoView: (options) => calls.push(["scrollIntoView", options]),
    focus: (options) => calls.push(["focus", options]),
  };
}

/** A root that answers only `[id="..."]` selectors, like the real lookup uses. */
function fakeRoot(elements) {
  return {
    querySelectorAll(selector) {
      const match = /^\[id="([^"]*)"\]$/.exec(selector);
      assert.ok(match, `unexpected selector ${selector}`);
      return elements.filter((element) => element.attributes.get("id") === match[1]);
    },
  };
}

test("A2uiSurface forwards a ref, so a Host can hold the locate handle", () => {
  assert.equal(A2uiSurface.$$typeof, Symbol.for("react.forward_ref"));
});

test("a title heading gets an id that belongs to its surface instance", () => {
  const first = surfaceAnchorPrefix(":r1:");
  const second = surfaceAnchorPrefix(":r2:");
  assert.equal(first, "lp-a2ui-r1");
  const inFirst = renderText(heading("title_02", "Summary"), context(first));
  const inSecond = renderText(heading("title_02", "Summary"), context(second));
  assert.equal(inFirst.type, "h2");
  assert.equal(inFirst.props.id, "lp-a2ui-r1-title_02");
  assert.equal(inSecond.props.id, "lp-a2ui-r2-title_02");
  assert.equal(renderText(heading("title_09", "Summary", "headline"), context(first)).props.id, "lp-a2ui-r1-title_09");
});

test("only once-drawn headings get an id", () => {
  const prefix = surfaceAnchorPrefix(":r1:");
  assert.equal(renderText(heading("text_03", "Body copy", "body"), context(prefix)).props.id, undefined);
  assert.equal(renderText(heading("title_02", "Summary"), context(undefined)).props.id, undefined);
  const row = childContext(context(prefix), "list_01", "/data/items/0");
  assert.equal(row.anchorPrefix, null);
  assert.equal(renderText(heading("title_02", "Summary"), row).props.id, undefined);
  // A static child keeps the prefix of its parent.
  assert.equal(childContext(context(prefix), "column_01").anchorPrefix, prefix);
});

test("component ids are encoded one to one and never break the selector", () => {
  assert.equal(componentAnchorId("p", "a:b"), "p-a%3Ab");
  assert.notEqual(componentAnchorId("p", "a b"), componentAnchorId("p", "a_b"));
  assert.doesNotMatch(componentAnchorId("p", 'x"]\\ y'), /["\\\s]/);
});

test("locate scrolls the heading into view and focuses it without adding a Tab stop", () => {
  const prefix = surfaceAnchorPrefix(":r1:");
  const target = fakeElement(componentAnchorId(prefix, "title_06"));
  assert.equal(locateComponentIn(fakeRoot([target]), prefix, "title_06", { behavior: "smooth" }), true);
  assert.deepEqual(target.calls, [
    ["setAttribute", "tabindex", "-1"],
    ["scrollIntoView", { block: "start", behavior: "smooth" }],
    ["focus", { preventScroll: true }],
  ]);
  // A second visit does not touch tabindex again, and the default is an instant jump.
  target.calls.length = 0;
  assert.equal(locateComponentIn(fakeRoot([target]), prefix, "title_06"), true);
  assert.deepEqual(target.calls.map(([name]) => name), ["scrollIntoView", "focus"]);
  assert.equal(target.calls[0][1].behavior, "auto");
});

test("an element that can already take focus keeps its own tabindex", () => {
  const prefix = surfaceAnchorPrefix(":r1:");
  const link = fakeElement(componentAnchorId(prefix, "link_01"), { focusable: true });
  assert.equal(locateComponentIn(fakeRoot([link]), prefix, "link_01"), true);
  assert.equal(link.attributes.has("tabindex"), false);
});

test("a missing, empty or repeated id changes nothing and returns false", () => {
  const prefix = surfaceAnchorPrefix(":r1:");
  const one = fakeElement(componentAnchorId(prefix, "title_02"));
  const twin = fakeElement(componentAnchorId(prefix, "title_02"));
  assert.equal(locateComponentIn(fakeRoot([one]), prefix, "title_99"), false);
  assert.equal(locateComponentIn(fakeRoot([one]), prefix, ""), false);
  assert.equal(locateComponentIn(null, prefix, "title_02"), false);
  assert.equal(locateComponentIn(fakeRoot([one, twin]), prefix, "title_02"), false);
  assert.deepEqual([...one.calls, ...twin.calls], []);
});

test("one surface never locates a heading that belongs to another surface", () => {
  const first = surfaceAnchorPrefix(":r1:");
  const second = surfaceAnchorPrefix(":r2:");
  const mine = fakeElement(componentAnchorId(first, "title_02"));
  const theirs = fakeElement(componentAnchorId(second, "title_02"));
  // Even if the other surface's heading were inside this root, the prefix keeps them apart.
  const root = fakeRoot([mine, theirs]);
  assert.equal(locateComponentIn(root, first, "title_02"), true);
  assert.deepEqual(theirs.calls, []);
  // And a lookup scoped to the other surface's root cannot reach this one.
  assert.equal(locateComponentIn(fakeRoot([theirs]), first, "title_02"), false);
});

test("the surface root is the only element the handle searches", async () => {
  const source = await readFile(new URL("../src/core/FoundationA2uiSurface.tsx", import.meta.url), "utf8");
  assert.match(source, /locateComponentIn\(rootRef\.current, anchorPrefix/);
  assert.doesNotMatch(source, /document\.(?:getElementById|querySelector)/);
});


test("bound boolean and zero text render their scalar value instead of unavailable fallback", () => {
  for (const value of [false,true,0]) {
    const ctx = context(undefined);
    ctx.binding.dataModel = {data:{v0:value}};
    const component = {...heading("boolean-text",{path:"/data/v0"},"body"),fallback:{strategy:"replace_with_text",text:"Content unavailable."}};
    const node = renderText(component,ctx);
    assert.equal(node.type,"p");
    assert.equal(node.props.children,String(value));
    assert.equal(node.props.className,"lp-body");
  }
});


test("shared scalar text cases reach the actual Text renderer unchanged", async () => {
  const fixture = JSON.parse(await readFile(new URL("../../../../contracts/fixtures/renderer/scalar-text.json",import.meta.url),"utf8"));
  for (const entry of fixture.cases.filter((item) => item.drawnText !== null)) {
    const ctx = context(undefined);
    ctx.binding.dataModel = {data:{v0:entry.value}};
    const component = {...heading(`case-${entry.id}`,{path:"/data/v0"},"body"),fallback:{strategy:"replace_with_text",text:"Content unavailable."}};
    assert.equal(renderText(component,ctx).props.children,entry.drawnText,entry.id);
  }
  // The string keeps its line break; the style sheet is what draws it as a new line, as Compose and SwiftUI do.
  const css = await readFile(new URL("../src/styles/renderer.css",import.meta.url),"utf8");
  assert.match(css,/:is\(\.lp-display, \.lp-title, \.lp-heading, \.lp-dek, \.lp-body, \.lp-caption, \.lp-kicker, \.lp-meta\) \{[^}]*white-space: pre-wrap;/u);
});

test("shared scalar text fixture follows refresh in the actual Text renderer", async () => {
  const fixture = JSON.parse(await readFile(new URL("../../../../contracts/fixtures/renderer/scalar-text.json",import.meta.url),"utf8"));
  for (const [messages,expected] of [[fixture.messages,fixture.before],[[...fixture.messages,fixture.update],fixture.after]]) {
    const state = readA2uiSurfaceStateFromMessages(messages);
    const ctx = context(undefined);
    ctx.binding.dataModel = state.dataModel;
    for (const [id,text] of Object.entries(expected)) assert.equal(renderText(state.components[id],ctx).props.children,text);
  }
});
