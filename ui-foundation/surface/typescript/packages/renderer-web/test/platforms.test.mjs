import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { rendererRegistry as foundationRendererRegistry } from "../dist/internal/dsh.js";
import { catalogExtensionPath } from "../scripts/generate-renderer-assets.mjs";

/**
 * The catalog's `platforms` says where a component is registered. On Web that is the
 * semantic registry plus Foundation's registry, which the complete surface composes;
 * anything else would fall through to the unsupported placeholder.
 */
test("catalog platforms match the Web registries", async () => {
  const catalog = JSON.parse(await readFile(catalogExtensionPath, "utf8"));
  const source = await readFile(new URL("../src/core/components.full.tsx", import.meta.url), "utf8");
  const start = source.indexOf("export const semanticRendererRegistry");
  const semanticRegistry = new Set(
    [...source.slice(start, source.indexOf("\n});", start)).matchAll(/^\s{2}([A-Za-z_][A-Za-z0-9_]*):/gm)]
      .map((match) => match[1]),
  );
  const listed = (foundation) => new Set(catalog.components
    .filter((entry) => (entry.roleKey === "foundation") === foundation && entry.platforms.includes("web"))
    .map((entry) => entry.a2uiComponent));
  const foundationRecords = catalog.components.filter((entry) => entry.roleKey === "foundation");

  assert.deepEqual([...semanticRegistry].sort(), [...listed(false)].sort());
  // Foundation's own registry test ties its registry to the public catalog; here only the
  // Catalog records about Foundation components are checked by their wire names.
  assert.deepEqual(
    foundationRecords.map((entry) => entry.a2uiComponent).filter((name) => name in foundationRendererRegistry).sort(),
    [...listed(true)].sort(),
  );
});
