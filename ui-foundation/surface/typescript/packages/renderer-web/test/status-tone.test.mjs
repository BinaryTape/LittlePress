import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { applyMessages, createEmptyA2uiState, legacyFoundationComponentAliases } from "../dist/index.js";
import { rendererRegistry as foundationRendererRegistry } from "../dist/internal/dsh.js";

// The same table is asserted by the Compose renderer (sdk-renderer-compose/src/jvmTest) and the
// SwiftUI renderer (LittlePressSDKTests) from synced copies, so a status colour and its default
// icon look the same on every platform.
const fixture = JSON.parse(await readFile(
  new URL("../../../../contracts/fixtures/renderer/status-tone.json", import.meta.url),
  "utf8",
));

const context = (dataModel) => ({ binding: { dataModel, itemPointer: null }, valueFunctions: undefined });

/** Depth-first list of every React element under `node`; components are not expanded. */
function elements(node) {
  if (node === null || node === undefined || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}

/** What a rendered chip shows: its label, the tone class it carries and the icon it draws. */
function drawnChip(tree) {
  const classes = String(tree.props.className).split(" ");
  const icon = elements(tree).find((element) => typeof element.props?.name === "string");
  const label = elements(tree).find((element) => element.type === "span" && typeof element.props?.children === "string");
  return {
    label: label?.props.children ?? null,
    tone: classes.find((name) => !["lp-pill", "lp-chip"].includes(name)) ?? null,
    icon: icon?.props.name ?? null,
  };
}

function renderChip(component, dataModel) {
  return drawnChip(foundationRendererRegistry["lp.chip"](component, context(dataModel)));
}

function renderIconTone(component, dataModel) {
  return foundationRendererRegistry["lp.icon"](component, context(dataModel)).props.tone;
}

test("the shared status tone cases hold on Web, bound through the data", () => {
  assert.ok(fixture.cases.length > 20);
  for (const entry of fixture.cases) {
    const dataModel = { data: { tone: entry.tone } };
    if (entry.component === "lp.chip") {
      const chip = { id: "chip", component: "lp.chip", label: "Status", tone: { path: "/data/tone" } };
      if (entry.leadingIcon !== null) chip.leadingIcon = entry.leadingIcon;
      const drawn = renderChip(chip, dataModel);
      assert.deepEqual([drawn.tone, drawn.icon], [entry.drawnTone, entry.drawnIcon], entry.id);
    } else {
      const icon = { id: "icon", component: "lp.icon", name: "plane", size: "md", tone: { path: "/data/tone" }, decorative: true };
      assert.equal(renderIconTone(icon, dataModel), entry.drawnTone, entry.id);
    }
  }
});

test("a written-out tone draws the same as the bound one", () => {
  for (const entry of fixture.cases.filter((item) => typeof item.tone === "string" && item.tone)) {
    if (entry.component === "lp.chip") {
      const chip = { id: "chip", component: "lp.chip", label: "Status", tone: entry.tone };
      if (entry.leadingIcon !== null) chip.leadingIcon = entry.leadingIcon;
      const drawn = renderChip(chip, {});
      assert.deepEqual([drawn.tone, drawn.icon], [entry.drawnTone, entry.drawnIcon], entry.id);
    } else {
      const icon = { id: "icon", component: "lp.icon", name: "plane", size: "md", tone: entry.tone, decorative: true };
      assert.equal(renderIconTone(icon, {}), entry.drawnTone, entry.id);
    }
  }
});

test("a data refresh recolours a bound chip and icon and swaps the chip's default icon", () => {
  const { refresh } = fixture;
  const draw = (state) => {
    const component = (id) => {
      const raw = state.components[id];
      return { ...raw, component: legacyFoundationComponentAliases[raw.component] ?? raw.component };
    };
    const chip = renderChip(component(refresh.chipId), state.dataModel);
    return {
      chipLabel: chip.label,
      chipTone: chip.tone,
      chipIcon: chip.icon,
      iconTone: renderIconTone(component(refresh.iconId), state.dataModel),
    };
  };
  const created = applyMessages(createEmptyA2uiState(), refresh.messages);
  assert.deepEqual(created.issues, []);
  assert.deepEqual(draw(created), refresh.before);
  const updated = applyMessages(created, [refresh.update]);
  assert.deepEqual(updated.issues, []);
  assert.deepEqual(draw(updated), refresh.after);
});

test("the public stylesheet colours every chip tone except the plain default", async () => {
  // Without these rules a Host that loads only this stylesheet sees every chip as the same grey
  // pill, so a refreshed colour would change nothing on screen.
  const css = await readFile(new URL("../src/styles/renderer.css", import.meta.url), "utf8");
  const catalog = JSON.parse(await readFile(
    new URL("../../../../contracts/catalog/base-catalog.json", import.meta.url),
    "utf8",
  ));
  const tone = catalog.components.find((component) => component.name === "lp.chip").props_schema.properties.tone;
  const tones = tone.anyOf.find((branch) => Array.isArray(branch.enum)).enum;
  assert.deepEqual(tones, ["default", "accent", "info", "positive", "warning", "danger"]);
  for (const name of tones.filter((value) => value !== "default")) {
    const rule = css.match(new RegExp(`\\.lp-chip\\.${name} \\{([^}]*)\\}`, "u"));
    assert.ok(rule, `${name} has no rule`);
    assert.match(rule[1], /(^|[\s;])color: var\(/u, `${name} sets no text colour`);
    assert.match(rule[1], /(^|[\s;])background: var\(/u, `${name} sets no background`);
  }
});

test("a kicker is muted only for its default tone, in the class and the stylesheet", async () => {
  // The compilers read a written-out plain as default before A2UI exists; a renderer that
  // meets plain in A2UI draws it like any other value, in the accent colour.
  const kicker = (tone) => foundationRendererRegistry["lp.kicker"](
    { id: "kicker", component: "lp.kicker", text: "Booking", tone },
    context({}),
  ).props.className;
  assert.equal(kicker("default"), "lp-kicker default");
  assert.equal(kicker("accent"), "lp-kicker");
  assert.equal(kicker("plain"), "lp-kicker");
  const css = await readFile(new URL("../src/styles/renderer.css", import.meta.url), "utf8");
  assert.match(css, /\.lp-kicker\.default[^{]*\{[^}]*color: var\(--muted\)/u);
  assert.doesNotMatch(css, /\.lp-kicker\.plain/u);
});
