import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { AtlasIcon } from "../dist/core/AtlasIcon.js";
import { lucidePackageVersion } from "../dist/core/iconNodes.generated.js";

const assets = JSON.parse(
  await readFile(new URL("../../../../contracts/catalog/generated/icon-assets.json", import.meta.url), "utf8"),
);

// React prop names that differ from the SVG attribute they write.
const attributeNames = { className: "class", strokeWidth: "stroke-width", strokeLinecap: "stroke-linecap", strokeLinejoin: "stroke-linejoin" };

/** `[tag, attributes, children]` of a React element, with attributes as the DOM receives them. */
function drawn(element) {
  const { children, ...props } = element.props;
  const attributes = Object.fromEntries(Object.entries(props).map(([key, value]) => [attributeNames[key] ?? key, String(value)]));
  return [element.type, attributes, [children ?? []].flat().map(drawn)];
}

/** `[tag, attributes, children]` of one asset's flat `<svg>` markup. */
function parsed(markup) {
  const element = (tag, source) => [tag, Object.fromEntries([...source.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]))];
  const [, rootSource, body] = markup.match(/^<svg([^>]*)>(.*)<\/svg>$/s);
  const children = [...body.matchAll(/<(\w+)([^>]*?)\/>/g)].map(([, tag, source]) => [...element(tag, source), []]);
  assert.equal(body.replace(/<(\w+)([^>]*?)\/>/g, ""), "", "asset markup is a flat list of self-closing shapes");
  return [...element("svg", rootSource), children];
}

test("Atlas icon assets use the Lucide version the renderer draws", () => {
  assert.equal(assets.lucide.package, "lucide-react");
  assert.equal(assets.lucide.version, lucidePackageVersion);
});

test("AtlasIcon draws every icon asset exactly, from the Lucide geometry", () => {
  assert.equal(assets.icons.length, 1778);
  for (const asset of assets.icons) {
    const slot = AtlasIcon({ name: asset.name, decorative: true });
    assert.ok(slot, `${asset.name} has no geometry`);
    assert.deepEqual(drawn(slot.props.children), parsed(asset.markup), `${asset.name} differs from its asset`);
  }
});

test("AtlasIcon keeps its fallback for a name without an asset", () => {
  assert.equal(AtlasIcon({ name: "not-an-icon", decorative: true }), null);
  assert.equal(AtlasIcon({ name: { toString: () => "calendar" }, decorative: true }), null);
  const fallback = AtlasIcon({ name: "not-an-icon", label: "Ticket" });
  assert.equal(fallback.props["data-icon-fallback"], "true");
  assert.equal(fallback.props.children, "Ticket");
});
