import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const releaseVersion = (await readFile(resolve(root, "../../../../../VERSION"), "utf8")).trim();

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

test("package exports only the complete renderer without private sibling access", async () => {
  const packageJson = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
  assert.equal(packageJson.name, "@littlepress/web");
  assert.equal(packageJson.version, releaseVersion);
  assert.deepEqual(Object.keys(packageJson.exports).sort(), [
    ".",
    "./internal/dsh",
    "./internal/relationship-graph",
    "./licenses/LUCIDE-LICENSE.txt",
    "./react",
    "./styles.css",
  ]);
  assert.equal(packageJson.dependencies, undefined);
  assert.equal(packageJson.devDependencies["lucide-react"], "1.33.0");
  assert.equal(packageJson.license, "Apache-2.0");
  assert.deepEqual(packageJson.files.sort(), ["LICENSE", "NOTICE", "dist", "licenses"]);
  await assert.rejects(access(resolve(root, "dist/base")), { code: "ENOENT" });
  await assert.rejects(access(resolve(root, "dist/styles/base.css")), { code: "ENOENT" });

  const files = (await filesUnder(resolve(root, "src"))).filter((file) => [".ts", ".tsx", ".css"].includes(extname(file)));
  for (const file of files) {
    const source = await readFile(file, "utf8");
    assert.doesNotMatch(source, /(?:\.\.\/){3,}|web\/catalog|shared\/catalog|@littlepress\/atlas-renderer/);
  }
});

test("the root package exports the wire protocol and artifact spec version formats", async () => {
  const publicApi = await import("../dist/index.js");
  assert.equal(publicApi.rendererVersion, releaseVersion);
  assert.equal(publicApi.rendererProtocolVersion, "1.0");
  assert.equal(publicApi.rendererSpecVersion, "v1.0");
  assert.equal(`v${publicApi.rendererProtocolVersion}`, publicApi.rendererSpecVersion);
});

test("the repository-only DSH entry exposes full composition without widening React", async () => {
  const internal = await import("../dist/internal/dsh.js");
  assert.deepEqual(Object.keys(internal).sort(), ["Surface", "rendererPrintMetadata", "rendererRegistry"]);
  const declaration = await readFile(resolve(root, "dist/internal/dsh.d.ts"), "utf8");
  assert.match(declaration, /RendererRegistry/);

  const publicReact = await import("../dist/react/index.js");
  assert.deepEqual(Object.keys(publicReact).sort(), ["A2uiSurface", "LittlePressAppearance", "LittlePressReportPage", "useLittlePressAppearance", "useSystemAppearance"]);
  const readme = await readFile(resolve(root, "README.md"), "utf8");
  assert.doesNotMatch(readme, /internal\/dsh/u);
});

test("neutral CSS is self-contained and keeps visible focus", async () => {
  const css = await readFile(resolve(root, "src/styles/renderer.css"), "utf8");
  assert.doesNotMatch(css, /@import/);
  assert.doesNotMatch(css, /letter-spacing:\s*-/);
  assert.match(css, /:focus-visible/);
  // Tappable controls keep a 44px floor; a Host can raise it with appearance minTouchTarget.
  assert.match(css, /min-height:\s*var\(--lp-min-touch, 44px\)/);
});

test("complete CSS is flattened in the required override order", async () => {
  const css = await readFile(resolve(root, "src/styles/styles.css"), "utf8");
  assert.doesNotMatch(css, /@import/);
  assert.ok(css.indexOf("---- renderer.css ----") < css.indexOf("---- pack-tokens.generated.css ----"));
  assert.ok(css.indexOf("---- pack-tokens.generated.css ----") < css.indexOf("---- semantic-foundation-tokens.css ----"));
  assert.ok(css.indexOf("---- semantic-foundation-tokens.css ----") < css.indexOf("---- semantic-print-fit.css ----"));
  // Print rules replace screen rules of the same weight, so they come last.
  assert.match(css.slice(css.lastIndexOf("/* ---- ")), /^\/\* ---- browser-print\.css ----/);
});

test("a static base list row stays content instead of a disabled control", async () => {
  const source = await readFile(resolve(root, "src/core/baseComponents.tsx"), "utf8");
  const block = source.slice(source.indexOf("const renderListRow"), source.indexOf("const renderDivider"));
  assert.match(block, /tap\s*\?/);
  assert.match(block, /<div className="lp-row">/);
  assert.doesNotMatch(block, /disabled=\{!tap\}/);
});
