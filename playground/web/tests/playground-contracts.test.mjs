import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const srcRoot = resolve(packageRoot, "src");
const playgroundRoot = resolve(srcRoot, "playground");

function normalizeText(value) {
  return value.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
}

async function readPackageJson() {
  return JSON.parse(await readFile(resolve(packageRoot, "package.json"), "utf8"));
}

async function listSourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const entryPath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listSourceFiles(entryPath)));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      files.push(entryPath);
    }
  }
  return files.sort();
}

/**
 * The playground shell is split across a controller, a composer, a preview
 * stage, and the run options panels. Contract assertions run against the
 * whole feature folder so a component move never silently drops behavior.
 */
async function readPlaygroundSources() {
  const files = await listSourceFiles(playgroundRoot);
  const contents = await Promise.all(files.map((file) => readFile(file, "utf8")));
  return contents.join("\n");
}

async function readPlaygroundFile(relativePath) {
  return readFile(resolve(playgroundRoot, relativePath), "utf8");
}

test("the Widget catalog accepts unchanged legacy entries without a top-level presentation", async () => {
  const { parseChatWidgetPresetCatalog } = await import("../src/playground/flow/widget/chatWidgetPresetCatalog.ts");
  const presentation = {
    project_id: "playground",
    question: "Show the summary.",
    allowed_actions: [],
    required_actions: [],
    footprint: "medium",
    state: "success",
    style_ref: "neutral",
    locale: "en",
    benchmark_id: "summary",
  };
  const catalog = {
    version: 1,
    providerId: "deterministic",
    model: "widget-recipes-v0",
    generatedAt: "2026-10-17T00:00:00Z",
    scenarios: [{
      id: "summary",
      title: "Summary",
      category: "summary",
      description: "Summary",
      prompt: presentation.question,
      request: presentation,
    }],
    entries: [{
      id: "legacy-summary",
      scenarioId: "summary",
      title: "Summary",
      userMessage: presentation.question,
      createdAt: "2026-10-17T00:00:00Z",
      footprint: "medium",
      styleRef: "neutral",
      providerId: "deterministic",
      simulation: { presentation },
      result: {},
      timing: { toolSimulationMs: 1, littlePressMs: 2, observedTotalMs: 3 },
    }],
  };

  assert.throws(() => parseChatWidgetPresetCatalog(catalog), /invalid public result/);
});

test("playground package stays in frontend-core verification and runs source-backed tests", async () => {
  const packageJson = await readPackageJson();
  assert.deepEqual(packageJson.littlepress?.verifyGroups, ["frontend-core"]);
  // Every source-backed test file has to stay wired into `test:unit`; a file that exists
  // but is never named is a test nobody runs. `test` and the module check both run it.
  const script = packageJson.scripts?.["test:unit"] ?? "";
  assert.match(script, /node --test \.\/tests\/playground-contracts\.test\.mjs/);
  for (const file of await readdir(resolve(packageRoot, "tests"))) {
    if (!file.endsWith(".test.mjs")) continue;
    assert.match(script, new RegExp(`\\./tests/${file.replace(/\./g, "\\.")}`), file);
  }
  assert.match(packageJson.scripts?.test ?? "", /corepack pnpm test:unit/);
  const check = await readFile(resolve(packageRoot, "../scripts/check.sh"), "utf8");
  assert.match(check, /--dir "\$MODULE_ROOT\/web" test:unit/);
});

test("playground readme describes the four pages and the local debugging boundary", async () => {
  const readme = normalizeText(await readFile(resolve(packageRoot, "README.md"), "utf8"));
  assert.match(readme, /four peer pages at a single flat level: Widget, LP-MDX, Report, and Aegis/);
  assert.match(readme, /Widget, Report, and the Aegis live assistant support live generation/);
  assert.match(readme, /not a customer admin console/);
  assert.match(readme, /no database, job queue, or production publishing backend/);
  assert.match(readme, /official generation service/);
});

test("the internal Report display document is the only Report type exported", async () => {
  const contractsRoot = resolve(packageRoot, "packages/playground-contracts");
  const contractsPackage = JSON.parse(await readFile(resolve(contractsRoot, "package.json"), "utf8"));
  assert.equal(contractsPackage.exports["./report-document"], "./src/report-document.ts");
  assert.equal(contractsPackage.exports["./report-output"], undefined);
  assert.equal(contractsPackage.exports["./report-stream-event"], undefined);
});






