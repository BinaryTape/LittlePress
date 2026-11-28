import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  foundationComponentNames,
  foundationKnownComponents,
  legacyFoundationComponentAliases,
} from "../src/core/catalog.ts";
import {
  composeRendererRegistries,
  RendererRegistryCollisionError,
} from "../src/core/context.ts";
import { lucideIconNames } from "../src/core/lucideIcons.ts";
import { lucideIconAliases, lucideIconNodes } from "../src/core/iconNodes.generated.ts";

test("the base registry covers every public catalog component and migration alias", async () => {
  const source = await readFile(new URL("../src/core/registry.tsx", import.meta.url), "utf8");
  const start = source.indexOf("const canonicalRendererRegistry");
  const end = source.indexOf("\n};", start);
  const canonicalNames = [...source.slice(start, end).matchAll(/^\s{2}"([^"]+)":/gm)].map((match) => match[1]);
  assert.deepEqual(canonicalNames, [...foundationComponentNames]);
  for (const name of foundationComponentNames) {
    assert.ok(foundationKnownComponents.has(name));
  }
  for (const legacyName of Object.keys(legacyFoundationComponentAliases)) {
    assert.ok(foundationKnownComponents.has(legacyName));
    assert.ok(foundationComponentNames.includes(legacyFoundationComponentAliases[legacyName]));
  }
  assert.match(source, /Object\.entries\(legacyFoundationComponentAliases\)/);
});

test("registry composition rejects component collisions", () => {
  const render = () => null;
  assert.throws(
    () => composeRendererRegistries({ "lp.text": render }, { "lp.text": render }),
    (error) => error instanceof RendererRegistryCollisionError && error.componentNames[0] === "lp.text",
  );
  assert.deepEqual(Object.keys(composeRendererRegistries({ a: render }, { b: render })).sort(), ["a", "b"]);
});

test("Foundation ships drawable Lucide geometry, not the private semantic index", () => {
  // Foundation bundles the whole pinned Lucide catalogue because the geometry is
  // public ISC data and a renderer that silently drops a name the compiler
  // accepted is worse than a slightly larger bundle. What must stay private is
  // the retrieval side: vectors, keywords, scores and usage roles.
  assert.ok(lucideIconNames.length > 0);
  assert.equal(new Set(lucideIconNames).size, lucideIconNames.length);
  assert.ok(lucideIconNames.every((name) => typeof name === "string" && name.length > 0));

  // Every accepted name must actually be drawable, directly or through an alias.
  for (const name of lucideIconNames) {
    const canonical = lucideIconAliases[name] ?? name;
    assert.ok(lucideIconNodes[canonical], `${name} is accepted but has no geometry`);
  }

  // The geometry carries drawing primitives only; no retrieval metadata leaks in.
  const forbidden = ["score", "keywords", "usageRoles", "usage_roles", "embedding", "vector", "meaning"];
  for (const [name, geometry] of Object.entries(lucideIconNodes)) {
    for (const [, attributes] of geometry) {
      for (const key of Object.keys(attributes)) {
        assert.ok(!forbidden.includes(key), `${name} carries retrieval metadata: ${key}`);
      }
    }
  }
});
