import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bundledTypesetter } from "../src/local-answers.js";
import { promisify } from "node:util";
import test from "node:test";

const run = promisify(execFile);
const owner = fileURLToPath(new URL("..", import.meta.url));
const temporaryRoot = resolve(owner, "../../../../tmp/dsh-build-tests");

async function enclosingPackage(filePath: string): Promise<{ name: string; version: string } | null> {
  let dir = dirname(filePath);
  while (true) {
    const manifestPath = resolve(dir, "package.json");
    if (existsSync(manifestPath)) {
      const pkg = JSON.parse(await readFile(manifestPath, "utf8")) as { name?: unknown; version?: unknown };
      if (typeof pkg.name === "string" && pkg.name.length > 0 && typeof pkg.version === "string" && pkg.version.length > 0) {
        return { name: pkg.name, version: pkg.version };
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

async function fixture() {
  await mkdir(temporaryRoot, { recursive: true });
  const root = await mkdtemp(join(temporaryRoot, "output-"));
  const source = join(root, "source");
  await mkdir(join(source, "scripts"), { recursive: true });
  await mkdir(join(source, "licenses"), { recursive: true });
  await mkdir(join(source, "src"));
  await copyFile(join(owner, "scripts/build.mjs"), join(source, "scripts/build.mjs"));
  await copyFile(join(owner, "licenses/napi-rs-wasm-runtime-LICENSE"), join(source, "licenses/napi-rs-wasm-runtime-LICENSE"));
  await symlink(join(owner, "node_modules"), join(source, "node_modules"), "junction");
  const manifest = JSON.stringify({
    name: "@littlepress/dsh", version: "0.0.1", private: true, type: "module",
    scripts: { build: "node scripts/build.mjs" }, dependencies: { sourceOnlySentinel: "1.0.0" },
  });
  await writeFile(join(source, "package.json"), manifest);
  await writeFile(join(source, "cordis.patch.yml"), "[]\n");
  for (const entry of ["tool", "local", "server"]) await writeFile(join(source, `src/${entry}.ts`), `export const ${entry} = true;\n`);
  await mkdir(join(source, "locale"));
  await writeFile(join(source, "locale/en.json"), "{}\n");
  await writeFile(join(source, "src/client.tsx"), "export const client = true;\n");
  return { root, source, manifest, build: (output: string) => run(process.execPath, [join(source, "scripts/build.mjs"), "--out-dir", output]) };
}

test("production bundles exclude LPML authoring and compiler modules and include Aegis UI runtime assets", async () => {
  await mkdir(temporaryRoot, { recursive: true });
  const workspace = await mkdtemp(join(temporaryRoot, "runtime-only-"));
  const output = join(workspace, "bundle");
  const metafilePath = join(workspace, "metafile.json");
  try {
    await run(process.execPath, [join(owner, "scripts/build.mjs"), "--out-dir", output, "--metafile", metafilePath]);
    const hostFiles = (await readdir(join(output, "dist"))).filter((file) => file.endsWith(".js") && file !== "client.js");
    assert.deepEqual(hostFiles.filter((file) => !file.startsWith("chunk-")).sort(), ["local.js", "server.js", "tool.js"]);
    for (const entry of [...hostFiles, "client.js"]) {
      const bundle = await readFile(join(output, "dist", entry), "utf8");
      assert.equal(/widgetLpmlSpec|WIDGET_LPML_FORMAT|WidgetLpmlFrontend|AuthoringParseError/u.exec(bundle)?.[0], undefined, entry);
    }
    // The standalone bundle ships root LICENSE/NOTICE, directly copied third-party notices/licenses,
    // and a verbatim license + NOTICE entry for every third-party JS package contributing bytes to
    // the production esbuild outputs.
    for (const file of [
      "LICENSE",
      "NOTICE",
      "licenses/LUCIDE-LICENSE.txt",
      "licenses/third-party/A2UI-APACHE-2.0.txt",
      "assets/answer-core/LICENSE.markdown-it",
      "assets/typeset/node_modules/ratex-wasm/LICENSE",
      "assets/typeset/node_modules/ratex-wasm/pkg/LICENSE",
    ]) {
      assert.ok((await readFile(join(output, file))).byteLength > 0, `expected non-empty packaged license file ${file}`);
    }
    const metaPayload = JSON.parse(await readFile(metafilePath, "utf8")) as {
      bundles: Array<{
        workDir: string;
        metafile: { outputs?: Record<string, { inputs?: Record<string, { bytesInOutput?: number }> }> };
      }>;
    };
    const contributingPackages = new Set<string>();
    for (const { workDir, metafile } of metaPayload.bundles) {
      for (const outputInfo of Object.values(metafile.outputs ?? {})) {
        for (const [rawInput, inputMeta] of Object.entries(outputInfo.inputs ?? {})) {
          if (!((inputMeta.bytesInOutput ?? 0) > 0)) continue;
          const cleaned = /^[a-z0-9_-]+:/iu.test(rawInput) ? rawInput.slice(rawInput.indexOf(":") + 1) : rawInput;
          const candidate = resolve(workDir, cleaned);
          if (!existsSync(candidate)) continue;
          const realInput = await realpath(candidate);
          if (!realInput.split(sep).includes("node_modules")) continue;
          const pkg = await enclosingPackage(realInput);
          assert.ok(pkg, `could not resolve enclosing package for bundled input ${realInput}`);
          if (pkg.name.startsWith("@littlepress/")) continue;
          contributingPackages.add(`${pkg.name}@${pkg.version}`);
        }
      }
    }
    assert.ok(contributingPackages.size >= 16, `expected >= 16 bundled third-party packages, got ${contributingPackages.size}`);
    const noticeText = await readFile(join(output, "NOTICE"), "utf8");
    const noticeEntries = new Map<string, string>();
    for (const line of noticeText.split("\n")) {
      const match = /^  (\S+@\S+) \([^)]+\): (licenses\/third-party\/\S+)$/u.exec(line);
      if (match) noticeEntries.set(match[1], match[2]);
    }
    for (const pkgId of contributingPackages) {
      const licenseRelPath = noticeEntries.get(pkgId);
      assert.ok(licenseRelPath, `bundled third-party package ${pkgId} missing from NOTICE`);
      assert.ok(
        (await readFile(join(output, licenseRelPath))).byteLength > 0,
        `bundled third-party package ${pkgId} has missing or empty license file ${licenseRelPath}`,
      );
    }
    const packagedThirdPartyFiles = new Set(await readdir(join(output, "licenses/third-party")));
    const expectedThirdPartyFiles = new Set([
      "A2UI-APACHE-2.0.txt",
      ...[...noticeEntries.values()].map((rel) => rel.slice("licenses/third-party/".length)),
    ]);
    assert.deepEqual([...packagedThirdPartyFiles].sort(), [...expectedThirdPartyFiles].sort());
    for (const expectedName of [
      "@deepseek-ai/dsh-typert-protocol",
      "@emnapi/core",
      "@emnapi/runtime",
      "@emnapi/wasi-threads",
      "@napi-rs/wasm-runtime",
      "@oxc-parser/binding-wasm32-wasip1",
      "@oxc-transform/binding-wasm32-wasip1",
      "@tybys/wasm-util",
      "ajv",
      "fast-deep-equal",
      "fast-uri",
      "highlight.js",
      "json-schema-traverse",
      "opentype.js",
      "oxc-parser",
      "oxc-transform",
    ]) {
      assert.ok(
        [...contributingPackages].some((pkgId) => pkgId.startsWith(`${expectedName}@`)),
        `expected ${expectedName} among bundled third-party packages`,
      );
    }
    // Every Rust crate linked into the answer-core WASM module has a NOTICE line and its packaged
    // licence texts under licenses/answer-core/, and nothing else is there.
    const rustEntries = new Map<string, string>();
    for (const line of noticeText.split("\n")) {
      const match = /^  (\S+) (\d\S*) \((.+)\): (licenses\/answer-core\/\S+)\/$/u.exec(line);
      if (match) rustEntries.set(`${match[1]} ${match[2]}`, match[4]);
    }
    assert.ok(rustEntries.size >= 50, `expected >= 50 linked Rust crates, got ${rustEntries.size}`);
    for (const [crate, dir] of rustEntries) {
      const files = await readdir(join(output, dir));
      assert.ok(files.length > 0, `Rust crate ${crate} has no licence files in ${dir}`);
      for (const file of files) {
        assert.ok((await readFile(join(output, dir, file))).byteLength > 0, `empty licence file ${dir}/${file}`);
      }
    }
    assert.deepEqual(
      (await readdir(join(output, "licenses/answer-core"))).sort(),
      [...rustEntries.values()].map((dir) => dir.slice("licenses/answer-core/".length)).sort(),
    );
    const rustNames = new Set([...rustEntries.keys()].map((entry) => entry.split(" ")[0]));
    for (const crate of ["markdown-it", "memchr", "aho-corasick", "icu_properties", "serde_json", "wasm-bindgen"]) {
      assert.ok(rustNames.has(crate), `expected Rust crate ${crate} in NOTICE`);
    }
    // Python-only crates and build-time proc macros are not linked into the WASM module.
    for (const crate of ["pyo3", "serde_derive", "syn"]) assert.ok(!rustNames.has(crate), crate);
    // The shared Rust LP-MDX answer compiler ships its WASM binary beside dist/.
    assert.ok(
      (await readFile(join(output, "assets/answer-core/littlepress_answer_wasm_bg.wasm"))).byteLength > 0,
      "expected non-empty assets/answer-core/littlepress_answer_wasm_bg.wasm",
    );
    const manifestHashes = new Map<string, string>();
    for (const version of ["2.0.0", "2.1.0", "2.2.0", "2.3.0"]) {
      const manifestBytes = await readFile(join(output, "assets/aegis-quickjs-ui", version, "manifest.json"));
      const manifest = JSON.parse(manifestBytes.toString("utf8"));
      assert.equal(manifest.runtime_id, "aegis-quickjs-ui");
      assert.equal(manifest.runtime_version, version);
      if (version !== "2.0.0") {
        assert.ok(manifest.image_limits, "2.1.0+ manifest must declare image_limits");
      } else {
        assert.equal(manifest.image_limits, undefined, "2.0.0 frozen manifest must not declare image_limits");
      }
      manifestHashes.set(version, manifestBytes.toString("base64"));
      for (const file of ["bootstrap.html", "bootstrap.js", "display.js", "worker.js", "scene3d.js", "NOTICE"]) {
        const bytes = await readFile(join(output, "assets/aegis-quickjs-ui", version, file));
        assert.ok(bytes.byteLength > 0, `expected non-empty bundled asset ${version}/${file}`);
      }
    }
    assert.notEqual(manifestHashes.get("2.0.0"), manifestHashes.get("2.1.0"), "2.0.0 and 2.1.0 manifests must be distinct");
    assert.equal(new Set(manifestHashes.values()).size, 4, "every bundled manifest must be distinct");
    for (const [version, modules] of [["2.2.0", ["scene3d.js"]], ["2.3.0", ["scene3d.js", "three-stage.js"]]] as const) {
      const manifest = JSON.parse(Buffer.from(manifestHashes.get(version)!, "base64").toString("utf8"));
      assert.deepEqual(manifest.modules.map((m: { asset_key: string }) => m.asset_key), modules);
    }
    // The answer compiler is bundled; native oxc bindings are never required at load time.
    const host = (await Promise.all(hostFiles.map((file) => readFile(join(output, "dist", file), "utf8")))).join("\n");
    assert.ok(host.includes("compileAnswerArtifact"));
    assert.doesNotMatch(host, /from ["']oxc-(parser|transform)["']/u);
    // Each component's title and description ship as locale files.
    for (const file of ["locale/en.json", "locale/zh.json", "locale/local/en.json", "locale/local/zh.json", "locale/server/en.json", "locale/server/zh.json"]) {
      assert.ok(JSON.parse(await readFile(join(output, file), "utf8")).meta.title, file);
    }
    // The output is the npm package: no private workspace dependencies left to resolve, and every
    // top-level entry it needs is listed in `files`.
    const published = JSON.parse(await readFile(join(output, "package.json"), "utf8"));
    assert.equal(published.private, undefined);
    assert.equal(published.dependencies, undefined);
    assert.equal(published.devDependencies, undefined);
    assert.equal(published.scripts, undefined);
    assert.ok(published.engines.dsh);
    assert.ok((await readFile(join(output, published.icon))).byteLength > 0);
    assert.deepEqual([...published.files].sort(), (await readdir(output)).filter((entry) => entry !== "package.json").sort());
    // The bundled typesetter loads its WASM engine and fonts from assets/typeset.
    for (const file of ["typeset.mjs", "node_modules/ratex-wasm/pkg/ratex_wasm_bg.wasm", "node_modules/ratex-wasm/fonts/KaTeX_Main-Regular.ttf"]) {
      assert.ok((await readFile(join(output, "assets/typeset", file))).byteLength > 0, file);
    }
    const typesetter = bundledTypesetter(pathToFileURL(join(output, "dist/tool.js")).href);
    const typeset = await typesetter.typeset("x^2+1", false);
    assert.equal(typeset.status, "ok");
    assert.ok(typeset.glyphs.length > 0);
    // The script checker runs from assets/aegis-check with WASI oxc, in a process that never
    // loads the workspace packages.
    for (const file of ["check.mjs", "parser.wasm32-wasip1.wasm", "transform.wasm32-wasip1.wasm"]) {
      assert.ok((await readFile(join(output, "assets/aegis-check", file))).byteLength > 0, file);
    }
    const program = "function App() {\n  const [n, setN] = useState(0);\n  return <Button onClick={() => setN(n + 1)}>{`Tapped ${n}`}</Button>;\n}";
    const script = [
      'import { pathToFileURL } from "node:url";',
      'import { bundledScriptChecker } from "./src/local-answers.ts";',
      "const checker = bundledScriptChecker(pathToFileURL(process.argv[1]).href);",
      `const good = await checker.check(${JSON.stringify(program)});`,
      'const bad = await checker.check("function App() { return <div>{ }");',
      // Programs using HostImage or CanvasExport need the 2.1.0 runtime, which the bundle also ships.
      'const image = await checker.check("function App() { return <HostImage imageKey=\\"photo\\" alt=\\"A photo\\" />; }");',
      'const canvas = await checker.check("function App() { return <Column><Canvas width={200} height={100} draw={() => {}} /><CanvasExport filename=\\"sketch.png\\" label=\\"Export PNG\\" /></Column>; }");',
      "console.log(JSON.stringify({ good: good.status, compiled: good.compiled?.length > 0, runtime: good.runtime?.id, version: good.runtime?.version, bad: bad.status, badCode: bad.code, image: image.status, imageVersion: image.runtime?.version, canvas: canvas.status, canvasVersion: canvas.runtime?.version }));",
    ].join("\n");
    const { stdout } = await run(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, join(output, "dist/tool.js")], { cwd: owner });
    assert.deepEqual(JSON.parse(stdout), { good: "ok", compiled: true, runtime: "aegis-quickjs-ui", version: "2.0.0", bad: "invalid", badCode: "PARSE_ERROR", image: "ok", imageVersion: "2.1.0", canvas: "ok", canvasVersion: "2.1.0" });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("build fails when a bundled third-party package or unverified fallback version has no packaged license file", async () => {
  const value = await fixture();
  try {
    for (const [pkgName, version, dirRel] of [
      ["fake-unlicensed-pkg", "1.0.0", "unlicensed/node_modules/fake-unlicensed-pkg"],
      ["@napi-rs/wasm-runtime", "999.0.0", "unverified-fallback/node_modules/@napi-rs/wasm-runtime"],
      ["@oxc-parser/binding-wasm32-wasip1", "999.0.0", "unverified-oxc/node_modules/@oxc-parser/binding-wasm32-wasip1"],
    ]) {
      const fakePkgDir = join(value.root, dirRel);
      await mkdir(fakePkgDir, { recursive: true });
      await writeFile(join(fakePkgDir, "package.json"), JSON.stringify({ name: pkgName, version, type: "module" }));
      await writeFile(join(fakePkgDir, "index.js"), "export const sentinel = 'unlicensed';\n");
      await writeFile(
        join(value.source, "src/tool.ts"),
        `export { sentinel } from "../../${dirRel}/index.js";\n`,
      );
      const escaped = `${pkgName}@${version}`.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      await assert.rejects(
        value.build(join(value.root, `out-${version}-${pkgName.replace(/[^a-z0-9]/giu, "-")}`)),
        new RegExp(`${escaped}.*has no packaged license file`, "u"),
      );
    }
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("build refuses source and ancestor directory aliases without overwriting the source manifest", async () => {
  const value = await fixture();
  try {
    for (const [name, target] of [["source-alias", value.source], ["ancestor-alias", value.root]]) {
      const alias = join(value.root, name);
      await symlink(target, alias, "junction");
      await assert.rejects(value.build(alias), /not the source package or one of its parent directories/);
      assert.equal(await readFile(join(value.source, "package.json"), "utf8"), value.manifest);
    }
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("build refuses generated entries that link back to source files", async () => {
  const value = await fixture();
  try {
    const sourceEntry = join(value.source, "src/tool.ts");
    const originalEntry = await readFile(sourceEntry, "utf8");
    for (const kind of ["manifest-symlink", "manifest-hardlink", "dist-directory", "dist-file"]) {
      const output = join(value.root, kind);
      await mkdir(output);
      if (kind === "manifest-symlink") await symlink(join(value.source, "package.json"), join(output, "package.json"));
      if (kind === "manifest-hardlink") await link(join(value.source, "package.json"), join(output, "package.json"));
      if (kind === "dist-directory") await symlink(value.source, join(output, "dist"), "junction");
      if (kind === "dist-file") {
        await mkdir(join(output, "dist"));
        await symlink(sourceEntry, join(output, "dist/tool.js"));
      }
      await assert.rejects(value.build(output), /linked build files or directories/);
      assert.equal(await readFile(join(value.source, "package.json"), "utf8"), value.manifest);
      assert.equal(await readFile(sourceEntry, "utf8"), originalEntry);
    }
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("build accepts a new dedicated output under a directory alias and preserves its source", async () => {
  const value = await fixture();
  try {
    const storage = join(value.root, "installed");
    const alias = join(value.root, "installed-alias");
    await mkdir(storage);
    await symlink(storage, alias, "junction");
    await value.build(join(alias, "widget"));
    const destination = join(storage, "widget");
    const installed = JSON.parse(await readFile(join(destination, "package.json"), "utf8"));
    assert.equal(installed.private, undefined);
    assert.equal(installed.scripts, undefined);
    assert.equal(installed.dependencies, undefined);
    assert.match(await readFile(join(destination, "dist/client.js"), "utf8"), /__ModuleLoader__/);
    assert.equal(await readFile(join(value.source, "package.json"), "utf8"), value.manifest);
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("documented DSH build and integration check scripts build @littlepress/aegis before generation/aegis-check", async () => {
  const repoRoot = resolve(owner, "../../../..");
  for (const rel of ["integrations/scripts/build-dsh-plugin.sh", "integrations/scripts/check.sh"]) {
    const text = await readFile(join(repoRoot, rel), "utf8");
    const aegisRuntimeBuild = text.indexOf("--filter @littlepress/aegis");
    const aegisCheckBuild = [
      text.indexOf('generation/aegis-check" run build'),
      text.indexOf("generation/aegis-check/scripts/build.sh"),
    ].find((index) => index >= 0) ?? -1;
    assert.ok(aegisRuntimeBuild >= 0, `${rel} must build @littlepress/aegis`);
    assert.ok(aegisCheckBuild > aegisRuntimeBuild, `${rel} must build @littlepress/aegis before generation/aegis-check`);
  }
});
