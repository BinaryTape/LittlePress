import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

async function filesUnder(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...await filesUnder(path));
    else files.push(path);
  }
  return files;
}

test("complete renderer code stays inside the Foundation package", async () => {
  const packageJson = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
  assert.equal(packageJson.name, "@littlepress/web");
  assert.equal(packageJson.dependencies, undefined);

  const sources = (await filesUnder(resolve(root, "src"))).filter((file) => [".ts", ".tsx"].includes(extname(file)));
  for (const file of sources) {
    const source = await readFile(file, "utf8");
    assert.doesNotMatch(source, /from ["'][^"']*(?:atlas\/renderer-web|ui-foundation\/typescript|web\/packages\/renderer|shared\/catalog-gen)/);
  }
});

test("the complete React entry exposes Host contracts without registry composition", async () => {
  const entry = await import("../dist/react/index.js");
  assert.deepEqual(Object.keys(entry).sort(), ["A2uiSurface", "LittlePressAppearance", "LittlePressReportPage", "useLittlePressAppearance", "useSystemAppearance"]);
  const declaration = await readFile(resolve(root, "dist/react/index.d.ts"), "utf8");
  assert.match(declaration, /A2uiActionHandler/);
  assert.match(declaration, /A2uiInputChange/);
  assert.match(declaration, /A2uiSurfaceHandle/);
  assert.doesNotMatch(declaration, /foundationRendererRegistry|composeRendererRegistries|RenderComponent|RendererRegistry/);
});

test("semantic behavior regressions remain covered", async () => {
  const componentFiles = (await filesUnder(resolve(root, "src/core/components")))
    .filter((file) => extname(file) === ".tsx");
  const source = (await Promise.all(componentFiles.map((file) => readFile(file, "utf8")))).join("\n");
  const flow = source.slice(source.indexOf("const renderStepFlow"), source.indexOf("const renderCountdownCard"));
  assert.match(flow, /findIndex\(\(step\) => stepState\(step\) === "current"\)/);
  assert.match(flow, /slice\(0, STEP_FLOW_MAX_STEPS\)/);
  assert.match(flow, /stepField\(component, "titleField"\)/);
  assert.match(source, /const STEP_FLOW_MAX_STEPS = 10;/);
  assert.match(flow, /aria-current=\{state === "current" \? "step" : undefined\}/);
});
