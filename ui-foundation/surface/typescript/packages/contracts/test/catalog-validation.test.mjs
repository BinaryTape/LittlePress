import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { LITTLEPRESS_CATALOG_ID, LITTLEPRESS_CATALOG_VERSION, validateCatalogMessages } from "../dist/catalogValidation.js";

const create = { version: "v1.0", createSurface: { surfaceId: "s", catalogId: LITTLEPRESS_CATALOG_ID } };
const STACK = { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children: [] };
const update = (components) => ({ version: "v1.0", updateComponents: { surfaceId: "s", components } });

test("exports the catalog identity", () => {
  assert.equal(LITTLEPRESS_CATALOG_ID, "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json");
  assert.equal(LITTLEPRESS_CATALOG_VERSION, "1.0.0");
});

test("accepts catalog components and ignores empty or non-array input", () => {
  assert.deepEqual(validateCatalogMessages([create, update([STACK])]), []);
  assert.deepEqual(validateCatalogMessages([]), []);
  assert.deepEqual(validateCatalogMessages("x"), []);
});

test("rejects unknown components and stray properties with indexed paths", () => {
  const unknown = validateCatalogMessages([create, update([{ id: "root", component: "Nope" }])]);
  assert.ok(unknown.length > 0);
  assert.ok(unknown.some((issue) => issue.path.startsWith("/a2ui/messages/1/updateComponents/components/0")));
  const stray = validateCatalogMessages([update([{ ...STACK, bogus: 1 }])]);
  assert.ok(stray.length > 0);
});

// The first-error validator decides alone whenever it accepts, so a list it accepts and the full
// validator rejects would skip catalog validation. Check both verdicts on every message list in this
// module's own fixtures and demo assets, and on seeded mutations of them that are mostly rejected.
const require = createRequire(import.meta.url);
const fullMessages = require("../dist/generated/littlepressCatalogValidator.cjs").messages;
const firstErrorMessages = require("../dist/generated/littlepressCatalogFirstErrorValidator.cjs").messages;
const UI_FOUNDATION = fileURLToPath(new URL("../../../../../", import.meta.url));
const CORPUS_DIRS = ["surface/contracts/fixtures", "android/demo-app/src/main/assets/presets", "android/demo-app/src/main/assets/answers"];

function messageLists() {
  const lists = [];
  const isMessage = (m) => m !== null && typeof m === "object" && m.version === "v1.0";
  const walk = (value) => {
    if (Array.isArray(value)) {
      if (value.length > 0 && value.every(isMessage)) lists.push(value);
      else value.forEach(walk);
    } else if (value !== null && typeof value === "object") {
      Object.values(value).forEach(walk);
    }
  };
  for (const dir of CORPUS_DIRS) {
    for (const file of readdirSync(join(UI_FOUNDATION, dir), { recursive: true }).filter((name) => name.endsWith(".json")).sort()) {
      walk(JSON.parse(readFileSync(join(UI_FOUNDATION, dir, file), "utf8")));
    }
  }
  return lists;
}

function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Changes one random node: drops or adds a key, swaps a value's type or value, or edits an array. */
function mutate(root, random, names) {
  const nodes = [];
  const collect = (value) => {
    if (value !== null && typeof value === "object") {
      nodes.push(value);
      Object.values(value).forEach(collect);
    }
  };
  collect(root);
  const node = nodes[Math.floor(random() * nodes.length)];
  const keys = Object.keys(node);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const replacements = [null, true, 0, -1, 1.5, "", "x", [], {}, pick(names)];
  if (Array.isArray(node)) {
    const roll = random();
    if (node.length > 0 && roll < 0.4) node.splice(Math.floor(random() * node.length), 1);
    else if (node.length > 0 && roll < 0.7) node.push(structuredClone(pick(node)));
    else node.push(pick(replacements));
    return;
  }
  const roll = random();
  if (keys.length > 0 && roll < 0.3) delete node[pick(keys)];
  else if (roll < 0.45) node[pick(["bogus", "id", "component", "children", "value", "path"])] = pick(replacements);
  else if (keys.length > 0 && roll < 0.6) node[pick(keys)] = pick(names);
  else if (keys.length > 0) node[pick(keys)] = pick(replacements);
}

test("the first-error validator accepts exactly what the full validator accepts", () => {
  const lists = messageLists();
  const names = [...new Set(lists.flatMap((list) => list.flatMap((m) => (m.createSurface?.components ?? m.updateComponents?.components ?? []).map((c) => c.component))))];
  assert.ok(lists.length >= 500, `expected the demo corpus, found ${lists.length} message lists`);
  assert.ok(names.length >= 50, `expected most catalog components, found ${names.length}`);
  const hand = [
    [create, update([STACK])],
    [create, update([{ id: "root", component: "Nope" }])],
    [update([{ ...STACK, bogus: 1 }])],
    [update([{ ...STACK, gap: "huge" }, { id: 7 }])],
    [{ version: "v0.9", createSurface: { surfaceId: "s" } }],
  ];
  const random = mulberry32(66);
  let rejected = 0;
  let checked = 0;
  const agree = (messages, label) => {
    const verdict = fullMessages(messages);
    assert.equal(firstErrorMessages(messages), verdict, label);
    if (!verdict) rejected += 1;
    checked += 1;
  };
  hand.forEach((messages, index) => agree(messages, `hand case ${index}`));
  lists.forEach((messages, index) => agree(messages, `corpus list ${index}`));
  for (const [index, list] of lists.entries()) {
    for (let round = 0; round < 8; round++) {
      const messages = structuredClone(list);
      for (let edits = 1 + Math.floor(random() * 3); edits > 0; edits--) mutate(messages, random, names);
      agree(messages, `mutation ${round} of corpus list ${index}: ${JSON.stringify(messages).slice(0, 300)}`);
    }
  }
  assert.ok(rejected > checked / 3 && rejected < checked, `expected a mix of verdicts, ${rejected} of ${checked} rejected`);
});

test("a rejected list reports every error of the full validator", () => {
  const messages = [update([{ ...STACK, gap: "huge" }, { id: 7 }])];
  assert.equal(fullMessages(messages), false);
  const expected = fullMessages.errors.map((error) => ({ path: `/a2ui/messages${error.instancePath}`, message: error.message ?? error.keyword }));
  assert.ok(expected.length > 1);
  assert.deepEqual(validateCatalogMessages(messages), expected);
});
