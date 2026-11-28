import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { lucideIconAliases, lucideIconNodes } from "../dist/core/iconNodes.generated.js";

const require = createRequire(import.meta.url);
const lucideRoot = dirname(require.resolve("lucide-react/package.json"));
const { default: dynamicIconImports } = await import(
  pathToFileURL(resolve(lucideRoot, "dist/esm/dynamicIconImports.mjs")).href
);
const { default: defaultAttributes } = await import(
  pathToFileURL(resolve(lucideRoot, "dist/esm/defaultAttributes.mjs")).href
);

/**
 * The bundled geometry is a build-time copy of upstream. These assertions cover
 * every published name, so a silently dropped attribute or a stale regeneration
 * fails here rather than showing up as a missing stroke in one icon.
 */
test("every published Lucide name resolves to geometry identical to upstream", async () => {
  const names = Object.keys(dynamicIconImports);
  assert.ok(names.length > 1000, "the pinned package should publish the full catalogue");

  const covered = new Set();
  for (const name of names) {
    const module = await dynamicIconImports[name]();
    const canonical = lucideIconAliases[name] ?? name;
    const geometry = lucideIconNodes[canonical];
    assert.ok(geometry, `${name} has no bundled geometry`);

    // Published names may resolve to the canonical module directly, so the
    // same geometry is reached through several names; count distinct icons.
    if (!Array.isArray(module.__iconNode)) continue;
    const upstream = module.__iconNode.map(([tag, attributes]) => {
      const { key, ...rest } = attributes;
      return [tag, rest];
    });
    assert.deepEqual(
      JSON.parse(JSON.stringify(geometry)),
      JSON.parse(JSON.stringify(upstream)),
      `${name} geometry differs from upstream`,
    );
    covered.add(canonical);
  }
  assert.equal(covered.size, Object.keys(lucideIconNodes).length);
});

test("every bundled name is a real upstream Lucide name", () => {
  // Canonical names used to be derived from `displayName`, which needs a lossy
  // PascalCase-to-kebab conversion: `ArrowDown01` became `arrow-down01` while
  // upstream publishes `arrow-down-0-1`. That put 95 names into the public
  // lp.icon enum that no Lucide user would recognise.
  const published = new Set(Object.keys(dynamicIconImports));
  for (const name of Object.keys(lucideIconNodes)) {
    assert.ok(published.has(name), `${name} is not a published Lucide name`);
  }
  for (const name of Object.keys(lucideIconAliases)) {
    assert.ok(published.has(name), `${name} is not a published Lucide name`);
  }
  const accepted = new Set([...Object.keys(lucideIconNodes), ...Object.keys(lucideIconAliases)]);
  assert.equal(accepted.size, published.size, "accepted names must match the published set exactly");
});

test("aliases point at real geometry and never at themselves", () => {
  for (const [alias, canonical] of Object.entries(lucideIconAliases)) {
    assert.notEqual(alias, canonical, `${alias} aliases itself`);
    assert.ok(lucideIconNodes[canonical], `${alias} points at missing icon ${canonical}`);
    assert.ok(!lucideIconNodes[alias], `${alias} is both an alias and canonical`);
  }
  // Compatibility names the Atlas catalogue relies on.
  assert.equal(lucideIconAliases.home, "house");
  assert.equal(lucideIconAliases.filter, "funnel");
});

test("bundled geometry carries only inert drawing primitives", () => {
  const tags = new Set(["path", "circle", "rect", "line", "ellipse", "polyline", "polygon"]);
  const attributes = new Set([
    "d", "cx", "cy", "r", "rx", "ry", "x", "y", "width", "height",
    "x1", "x2", "y1", "y2", "fill", "points",
  ]);
  for (const [name, geometry] of Object.entries(lucideIconNodes)) {
    for (const [tag, attrs] of geometry) {
      assert.ok(tags.has(tag), `${name} uses <${tag}>`);
      for (const [attribute, value] of Object.entries(attrs)) {
        assert.ok(attributes.has(attribute), `${name} uses ${attribute}`);
        assert.ok(
          typeof value === "string" || typeof value === "number",
          `${name}.${attribute} is not a primitive`,
        );
        // No scripting, no remote references, no styling can reach the DOM.
        assert.ok(!/^\s*(javascript|data):/iu.test(String(value)), `${name}.${attribute} carries a URL scheme`);
      }
    }
  }
});

test("the svg root still matches the pinned upstream defaults", async () => {
  const { LucideIcon } = await import("../dist/core/LucideIcon.js");
  const element = LucideIcon({ name: "hospital", decorative: true });
  const svg = element.props.children;
  for (const [attribute, value] of Object.entries(defaultAttributes)) {
    assert.equal(svg.props[attribute], value, `svg ${attribute} drifted from upstream`);
  }
  assert.equal(svg.props["aria-hidden"], "true");
  assert.equal(svg.props.children.length, lucideIconNodes.hospital.length);
});
