import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = resolve(packageRoot, "../../../../..");

test("one asset generation incorporates changed source data into every generated consumer", async () => {
  const temporary = await realpath(await mkdtemp(resolve(tmpdir(), "lp-renderer-assets-")));
  try {
    const fixturePackage = resolve(temporary, "ui-foundation/surface/typescript/packages/renderer-web");
    const fixtureCatalog = resolve(temporary, "ui-foundation/surface/contracts/catalog/generated");
    await mkdir(resolve(fixturePackage, "scripts"), { recursive: true });
    await mkdir(resolve(fixturePackage, "src/core/catalog"), { recursive: true });
    await mkdir(resolve(fixturePackage, "src/core/appearance"), { recursive: true });
    await mkdir(fixtureCatalog, { recursive: true });
    await cp(resolve(packageRoot, "src/styles"), resolve(fixturePackage, "src/styles"), { recursive: true });
    await cp(resolve(packageRoot, "scripts/generate-renderer-assets.mjs"), resolve(fixturePackage, "scripts/generate-renderer-assets.mjs"));
    for (const name of ["component-definitions.json", "style-tokens.json", "icon-runtime-manifest.json", "icon-assets.json", "theme-presets.json"]) {
      await cp(resolve(repoRoot, "ui-foundation/surface/contracts/catalog/generated", name), resolve(fixtureCatalog, name));
    }
    const tokenPath = resolve(fixtureCatalog, "style-tokens.json");
    const tokens = JSON.parse(await readFile(tokenPath, "utf8"));
    tokens.commonTokens = { ...tokens.commonTokens, "generation-probe": "123px" };
    await writeFile(tokenPath, JSON.stringify(tokens));
    const catalogPath = resolve(fixtureCatalog, "component-definitions.json");
    const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
    catalog.catalog.a2uiSpecVersion = "v9.8";
    await writeFile(catalogPath, JSON.stringify(catalog));
    const presetsPath = resolve(fixtureCatalog, "theme-presets.json");
    const presets = JSON.parse(await readFile(presetsPath, "utf8"));
    presets.presets.companion.id = "generation-probe";
    await writeFile(presetsPath, JSON.stringify(presets));
    const generator = resolve(fixturePackage, "scripts/generate-renderer-assets.mjs");
    execFileSync(process.execPath, [generator], { stdio: "pipe" });
    assert.ok((await readFile(resolve(fixturePackage, "src/styles/styles.css"), "utf8")).includes("--generation-probe: 123px"), "flattened CSS must use this invocation's changed tokens");
    const generatedCatalog = await readFile(resolve(fixturePackage, "src/core/catalog/catalog-index.generated.ts"), "utf8");
    assert.match(generatedCatalog, /rendererProtocolVersion = "9\.8"/);
    assert.match(generatedCatalog, /rendererSpecVersion = "v9\.8"/);
    assert.match(await readFile(resolve(fixturePackage, "src/core/appearance/presets.generated.ts"), "utf8"), /"id": "generation-probe"/);
    execFileSync(process.execPath, [generator, "--check"], { stdio: "pipe" });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
