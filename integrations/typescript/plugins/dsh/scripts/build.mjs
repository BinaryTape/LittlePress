import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile, copyFile, realpath, lstat, rm, cp } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// Resolve existing ancestors too, since a new output may sit under a directory symlink.
async function physicalDirectory(directory) {
  try {
    return await realpath(directory);
  } catch (error) {
    const parent = dirname(directory);
    if (error.code !== "ENOENT" || parent === directory) throw error;
    return resolve(await physicalDirectory(parent), basename(directory));
  }
}

const packageRoot = await realpath(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const repositoryRoot = resolve(packageRoot, "../../../..");
const { values } = parseArgs({
  options: {
    "out-dir": { type: "string" },
    debug: { type: "boolean", default: false },
    metafile: { type: "string" },
  },
});
const requestedOutput = values["out-dir"] ?? process.env.LITTLEPRESS_DSH_PLUGIN_DIR;
const output = await physicalDirectory(requestedOutput ? resolve(requestedOutput) : resolve(repositoryRoot, "build/littlepress-dsh"));
// A release build is minified (names kept, so stack traces and `name` checks still read); --debug keeps
// the source readable and adds source maps instead.
const debugOptions = values.debug ? { sourcemap: "linked", sourcesContent: true } : { minify: true, keepNames: true };
const manifest = JSON.parse(await readFile(resolve(packageRoot, "package.json"), "utf8"));
const sourceFromOutput = relative(output, packageRoot);
if (sourceFromOutput === "" || (!isAbsolute(sourceFromOutput) && sourceFromOutput !== ".." && !sourceFromOutput.startsWith(`..${sep}`))) {
  throw new Error("Choose a dedicated output directory, not the source package or one of its parent directories.");
}
try {
  const existing = JSON.parse(await readFile(resolve(output, "package.json"), "utf8"));
  if (existing.name !== manifest.name) throw new Error("The output directory contains another package. Choose a dedicated LittlePress plugin directory.");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const AEGIS_UI_VERSIONS = ["2.0.0", "2.1.0", "2.2.0", "2.3.0"];
// One Host entry per bundle component: the core (`.`), DSH model (`./local`) and the LittlePress
// server (`./server`). They share chunks so the core's service class exists once per Host.
const HOST_ENTRIES = ["tool", "local", "server"];
const AEGIS_UI_ASSETS = [
  "manifest.json",
  "bootstrap.html",
  "bootstrap.js",
  "display.js",
  "worker.js",
  "scene3d.js",
  "NOTICE",
];

// Existing generated entries must not redirect writes into a source file or another directory.
async function assertNotLinked(path) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || (info.isFile() && info.nlink > 1)) {
      throw new Error("Choose an output directory without linked build files or directories.");
    }
    return info;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

for (const entry of [
  "package.json",
  "cordis.patch.yml",
  "icon.svg",
  "LICENSE",
  "NOTICE",
  "dist",
  ...HOST_ENTRIES.flatMap((entry) => [`dist/${entry}.js`, `dist/${entry}.js.map`]),
  "dist/client.js",
  "dist/client.js.map",
  "locale",
  "licenses",
  "licenses/LUCIDE-LICENSE.txt",
  "licenses/third-party",
  "licenses/answer-core",
  "assets",
  "assets/aegis-quickjs-ui",
  "assets/answer-core",
  "assets/answer-core/littlepress_answer_wasm_bg.wasm",
  "assets/answer-core/LICENSE.markdown-it",
  "assets/typeset",
  "assets/typeset/typeset.mjs",
  "assets/aegis-check",
  "assets/aegis-check/check.mjs",
  "assets/aegis-check/parser.wasm32-wasip1.wasm",
  "assets/aegis-check/transform.wasm32-wasip1.wasm",
  ...AEGIS_UI_VERSIONS.flatMap((version) => [
    `assets/aegis-quickjs-ui/${version}`,
    ...AEGIS_UI_ASSETS.map((file) => `assets/aegis-quickjs-ui/${version}/${file}`),
  ]),
]) {
  await assertNotLinked(resolve(output, entry));
}
await mkdir(resolve(output, "dist"), { recursive: true });
// Shared chunks have content hashes, so chunks from an earlier build are removed first. They sit
// beside the entries because the bundled code resolves `../assets` from its own location.
for (const file of await readdir(resolve(output, "dist"))) {
  if (/^chunk-[\w-]+\.js(?:\.map)?$/u.test(file)) {
    const path = resolve(output, "dist", file);
    if ((await lstat(path)).isSymbolicLink()) throw new Error("Choose an output directory without linked build files or directories.");
    await rm(path);
  }
}

const buildRecords = [];

const hostBuild = await build({
  // Identifiers stay unmangled in the Host bundle: with them renamed, DSH still loads the plugin but
  // the client draws every script block as its fallback text (seen on DSH 0.2.2-rc.5).
  ...(values.debug ? debugOptions : { minifyWhitespace: true, minifySyntax: true }),
  absWorkingDir: packageRoot,
  entryPoints: Object.fromEntries(HOST_ENTRIES.map((entry) => [entry, `src/${entry}.ts`])),
  outdir: resolve(output, "dist"),
  splitting: true,
  chunkNames: "chunk-[hash]",
  bundle: true,
  metafile: true,
  platform: "node",
  format: "esm",
  target: "node24",
  tsconfigRaw: {
    compilerOptions: {
      experimentalDecorators: false,
    },
  },
  // The Aegis script checker is a separate bundle in assets/aegis-check (see below); the dynamic
  // import in generation-answer's default checker is never reached.
  external: ["@deepseek-ai/*", "zod", "@littlepress/generation-aegis-check", "@littlepress/generation-aegis-check/*"],
  logLevel: "info",
});
buildRecords.push({ workDir: packageRoot, metafile: hostBuild.metafile });

// The deterministic LP-MDX answer compiler core is a WebAssembly module read from disk beside dist/.
const answerCoreOut = resolve(output, "assets/answer-core");
await mkdir(answerCoreOut, { recursive: true });
const answerWasm = fileURLToPath(import.meta.resolve("@littlepress/generation-answer/wasm/littlepress_answer_wasm_bg.wasm"));
for (const file of ["littlepress_answer_wasm_bg.wasm", "LICENSE.markdown-it"]) {
  await copyFile(resolve(dirname(answerWasm), file), resolve(answerCoreOut, file));
}

// The math typesetter reads its WASM engine and fonts from disk, so it ships as assets next to dist/.
const typesetOut = resolve(output, "assets/typeset");
const typesetRoot = resolve(repositoryRoot, "generation/typeset");
const ratexRoot = realpath(resolve(typesetRoot, "node_modules/ratex-wasm"));
await mkdir(resolve(typesetOut, "node_modules/ratex-wasm/pkg"), { recursive: true });
await mkdir(resolve(typesetOut, "node_modules/ratex-wasm/fonts"), { recursive: true });
const typesetBuild = await build({
  ...debugOptions,
  absWorkingDir: typesetRoot,
  entryPoints: ["src/typeset.mjs"],
  outfile: resolve(typesetOut, "typeset.mjs"),
  bundle: true,
  metafile: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["ratex-wasm", "ratex-wasm/*"],
  logLevel: "info",
});
buildRecords.push({ workDir: typesetRoot, metafile: typesetBuild.metafile });
const ratex = await ratexRoot;
for (const file of ["package.json", "LICENSE", "fonts.css", "pkg/package.json", "pkg/LICENSE", "pkg/ratex_wasm.js", "pkg/ratex_wasm_bg.wasm"]) {
  await copyFile(resolve(ratex, file), resolve(typesetOut, "node_modules/ratex-wasm", file));
}
for (const file of await readdir(resolve(ratex, "fonts"))) {
  if (/^KaTeX_[\w-]+\.ttf$/u.test(file)) await copyFile(resolve(ratex, "fonts", file), resolve(typesetOut, "node_modules/ratex-wasm/fonts", file));
}

// The Aegis script checker parses and compiles with oxc, whose native bindings differ per platform.
// The plugin bundles the WASI builds instead, so one directory serves every platform: the checker
// is an ES module that reads the two .wasm files next to it.
const aegisOut = resolve(output, "assets/aegis-check");
await mkdir(aegisOut, { recursive: true });
const requireFromPlugin = createRequire(resolve(packageRoot, "package.json"));
const parserWasi = dirname(requireFromPlugin.resolve("@oxc-parser/binding-wasm32-wasip1/package.json"));
const transformWasi = dirname(requireFromPlugin.resolve("@oxc-transform/binding-wasm32-wasip1/package.json"));
const checkerRoot = dirname(dirname(fileURLToPath(import.meta.resolve("@littlepress/generation-aegis-check/ui"))));
const oxcFrom = createRequire(resolve(checkerRoot, "package.json"));
const checkerBuild = await build({
  ...debugOptions,
  absWorkingDir: packageRoot,
  entryPoints: [fileURLToPath(import.meta.resolve("@littlepress/generation-aegis-check/ui"))],
  outfile: resolve(aegisOut, "check.mjs"),
  bundle: true,
  metafile: true,
  platform: "node",
  format: "esm",
  target: "node24",
  banner: { js: 'import { createRequire as __cr } from "node:module"; import { dirname as __dn } from "node:path"; import { fileURLToPath as __fu } from "node:url"; const require = __cr(import.meta.url); const __dirname = __dn(__fu(import.meta.url));' },
  alias: {
    // Resolve to the browser/WASM entries of oxc, whose bindings are the WASI packages below.
    "oxc-parser": resolve(dirname(oxcFrom.resolve("oxc-parser/package.json")), "src-js/wasm.js"),
    "oxc-transform": resolve(dirname(oxcFrom.resolve("oxc-transform/package.json")), "browser.js"),
    "@oxc-parser/binding-wasm32-wasip1": resolve(parserWasi, "parser.wasip1.cjs"),
    "@oxc-transform/binding-wasm32-wasip1": resolve(transformWasi, "transform.wasip1.cjs"),
  },
  logLevel: "info",
});
buildRecords.push({ workDir: packageRoot, metafile: checkerBuild.metafile });
await copyFile(resolve(parserWasi, "parser.wasm32-wasip1.wasm"), resolve(aegisOut, "parser.wasm32-wasip1.wasm"));
await copyFile(resolve(transformWasi, "transform.wasm32-wasip1.wasm"), resolve(aegisOut, "transform.wasm32-wasip1.wasm"));

const clientBuild = await build({
  ...(values.debug ? debugOptions : { minify: true }),
  absWorkingDir: packageRoot,
  entryPoints: ["src/client.tsx"],
  outfile: resolve(output, "dist/client.js"),
  bundle: true,
  metafile: true,
  platform: "browser",
  format: "cjs",
  target: "es2022",
  jsx: "automatic",
  loader: { ".css": "text" },
  // Only modules whose single instance DSH shares with plugin clients stay external. The client
  // bundles about 2.5 KB of @deepseek-ai/dsh-typert-protocol (the devDependency version, MIT, listed
  // in NOTICE) although the Host entries take it as a peer: `createTypertRemoteInfo` is a stateless
  // helper that turns the answer remote spec into method descriptors, and DSH does not expose the
  // package to client modules. The descriptor format crosses the wire, so the versions in
  // engines.dsh are the ones tested with this bundled copy.
  external: [
    "react",
    "react/jsx-runtime",
    "react-dom",
    "zod",
    "@deepseek-ai/dsh-client-ui-primitives",
    "@deepseek-ai/dsh-client-ui-slots",
    "@deepseek-ai/dsh-client-store",
  ],
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{
    name: "inline-renderer-styles",
    setup(builder) {
      // Flatten the renderer CSS before placing it in Shadow DOM.
      builder.onLoad({ filter: /\.css$/ }, async ({ path }) => {
        const css = await build({ absWorkingDir: packageRoot, entryPoints: [path], bundle: true, write: false, minify: true, metafile: true });
        buildRecords.push({ workDir: packageRoot, metafile: css.metafile });
        return { contents: `export default ${JSON.stringify(css.outputFiles[0].text)}`, loader: "js" };
      });
    },
  }],
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory(require){const module={exports:{}};const exports=module.exports;` },
  footer: { js: "return module.exports;}});" },
  logLevel: "info",
});
buildRecords.push({ workDir: packageRoot, metafile: clientBuild.metafile });

// Derive third-party JS licenses automatically from the actual esbuild bundle outputs.
const oxcParserManifestPath = oxcFrom.resolve("oxc-parser/package.json");
const oxcTransformManifestPath = oxcFrom.resolve("oxc-transform/package.json");
const oxcParserVersion = JSON.parse(await readFile(oxcParserManifestPath, "utf8")).version;
const oxcTransformVersion = JSON.parse(await readFile(oxcTransformManifestPath, "utf8")).version;
const PACKAGE_LICENSE_FALLBACKS = new Map([
  // Upstream npm tarballs that omit their LICENSE file: pin each fallback to its verified version
  // (or matching parent monorepo version) so upgrades cannot silently reuse a stale license text.
  ["@napi-rs/wasm-runtime@1.2.7", { path: resolve(packageRoot, "licenses/napi-rs-wasm-runtime-LICENSE"), filename: "LICENSE" }],
  [`@oxc-parser/binding-wasm32-wasip1@${oxcParserVersion}`, { path: resolve(dirname(oxcParserManifestPath), "LICENSE"), filename: "LICENSE" }],
  [`@oxc-transform/binding-wasm32-wasip1@${oxcTransformVersion}`, { path: resolve(dirname(oxcTransformManifestPath), "LICENSE"), filename: "LICENSE" }],
]);

async function findEnclosingPackage(filePath) {
  let dir = dirname(filePath);
  while (true) {
    const manifestPath = resolve(dir, "package.json");
    if (existsSync(manifestPath)) {
      const pkg = JSON.parse(await readFile(manifestPath, "utf8"));
      if (typeof pkg.name === "string" && pkg.name.length > 0 && typeof pkg.version === "string" && pkg.version.length > 0) {
        const license = typeof pkg.license === "string"
          ? pkg.license
          : (typeof pkg.license?.type === "string" ? pkg.license.type : "see license file");
        return { dir, name: pkg.name, version: pkg.version, license };
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

async function resolvePackageLicense(pkg) {
  const entries = (await readdir(pkg.dir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^(?:licen[cs]e|copying)(?:[-.][\w.-]+)?$/iu.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  if (entries.length > 0) return { path: resolve(pkg.dir, entries[0]), filename: entries[0] };
  const fallback = PACKAGE_LICENSE_FALLBACKS.get(`${pkg.name}@${pkg.version}`);
  if (fallback && existsSync(fallback.path)) return fallback;
  throw new Error(`Bundled third-party package ${pkg.name}@${pkg.version} (${pkg.dir}) has no packaged license file.`);
}

const bundledThirdParty = new Map();
for (const { workDir, metafile } of buildRecords) {
  for (const outputInfo of Object.values(metafile.outputs ?? {})) {
    for (const [rawInput, inputMeta] of Object.entries(outputInfo.inputs ?? {})) {
      if (!(inputMeta.bytesInOutput > 0)) continue;
      const cleaned = /^[a-z0-9_-]+:/iu.test(rawInput) ? rawInput.slice(rawInput.indexOf(":") + 1) : rawInput;
      const candidate = resolve(workDir, cleaned);
      if (!existsSync(candidate)) continue;
      const realInput = await realpath(candidate);
      if (!realInput.split(sep).includes("node_modules")) continue;
      const pkg = await findEnclosingPackage(realInput);
      if (!pkg) throw new Error(`Could not locate package.json for bundled third-party input ${realInput}.`);
      if (pkg.name.startsWith("@littlepress/")) continue;
      const key = `${pkg.name}@${pkg.version}`;
      if (!bundledThirdParty.has(key)) {
        const resolvedLicense = await resolvePackageLicense(pkg);
        bundledThirdParty.set(key, { ...pkg, licensePath: resolvedLicense.path, licenseName: resolvedLicense.filename });
      }
    }
  }
}

const sortedThirdParty = [...bundledThirdParty.values()].sort(
  (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
);
const versionCounts = new Map();
for (const pkg of sortedThirdParty) {
  versionCounts.set(pkg.name, (versionCounts.get(pkg.name) ?? 0) + 1);
}

// The output directory is the npm package that `dsh plugin add` installs. Every LittlePress module
// it imports is already bundled, so the manifest drops the private workspace dependencies, and it
// drops `private` too: the source package stays unpublishable, this bundle is the published file.
const { dependencies, devDependencies, scripts, private: _sourceOnly, ...publishedManifest } = manifest;
const installedManifest = {
  ...publishedManifest,
  icon: "./icon.svg",
  files: ["dist", "assets", "locale", "licenses", "cordis.patch.yml", "icon.svg", "LICENSE", "NOTICE"],
};
await writeFile(resolve(output, "package.json"), `${JSON.stringify(installedManifest, null, 2)}\n`);
await copyFile(resolve(packageRoot, "cordis.patch.yml"), resolve(output, "cordis.patch.yml"));
await copyFile(resolve(repositoryRoot, "docs/brand/logo.svg"), resolve(output, "icon.svg"));
await copyFile(resolve(repositoryRoot, "LICENSE"), resolve(output, "LICENSE"));
// Component titles and descriptions: locale/<lang>.json for the core, locale/<subpath>/<lang>.json for the others.
await rm(resolve(output, "locale"), { recursive: true, force: true });
await cp(resolve(packageRoot, "locale"), resolve(output, "locale"), { recursive: true });

const thirdPartyLicenseOut = resolve(output, "licenses/third-party");
const existingThirdPartyDir = await assertNotLinked(thirdPartyLicenseOut);
if (existingThirdPartyDir?.isDirectory()) {
  for (const file of await readdir(thirdPartyLicenseOut)) {
    const filePath = resolve(thirdPartyLicenseOut, file);
    await assertNotLinked(filePath);
    await rm(filePath, { recursive: true, force: true });
  }
}
await mkdir(thirdPartyLicenseOut, { recursive: true });
await copyFile(fileURLToPath(import.meta.resolve("@littlepress/web/licenses/LUCIDE-LICENSE.txt")), resolve(output, "licenses/LUCIDE-LICENSE.txt"));
await copyFile(resolve(repositoryRoot, "ui-foundation/surface/licenses/APACHE-2.0.txt"), resolve(thirdPartyLicenseOut, "A2UI-APACHE-2.0.txt"));

const generatedNoticeLines = [];
for (const pkg of sortedThirdParty) {
  const safeName = pkg.name.replace(/^@/u, "").replace(/\//gu, "__");
  const versionSuffix = (versionCounts.get(pkg.name) ?? 0) > 1 ? `@${pkg.version}` : "";
  const licenseFilename = `${safeName}${versionSuffix}-${pkg.licenseName}`;
  const destination = resolve(thirdPartyLicenseOut, licenseFilename);
  await copyFile(pkg.licensePath, destination);
  if ((await readFile(destination)).byteLength === 0) {
    throw new Error(`Packaged license file for ${pkg.name}@${pkg.version} is empty: ${pkg.licensePath}`);
  }
  generatedNoticeLines.push(`  ${pkg.name}@${pkg.version} (${pkg.license}): licenses/third-party/${licenseFilename}`);
}

// The answer-core WebAssembly module statically links Rust crates. They are the crates cargo
// resolves from generation/answer-core/Cargo.lock for the wasm32 build of littlepress-answer-wasm:
// normal dependencies, not followed through proc macros, which only run at build time.
function linkedRustCrates() {
  let metadata;
  try {
    metadata = JSON.parse(execFileSync(
      "cargo",
      ["metadata", "--format-version", "1", "--locked", "--filter-platform", "wasm32-unknown-unknown"],
      { cwd: resolve(repositoryRoot, "generation/answer-core"), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    ));
  } catch (error) {
    throw new Error(`cargo metadata failed, so the Rust crates in the answer-core WASM module cannot be listed: ${error.message}`);
  }
  const packages = new Map(metadata.packages.map((pkg) => [pkg.id, pkg]));
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const root = metadata.packages.find((pkg) => pkg.name === "littlepress-answer-wasm");
  if (!root) throw new Error("littlepress-answer-wasm is missing from the answer-core workspace.");
  const linked = new Set();
  const stack = [root.id];
  while (stack.length > 0) {
    const id = stack.pop();
    if (linked.has(id) || packages.get(id).targets.some((target) => target.kind.includes("proc-macro"))) continue;
    linked.add(id);
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some((kind) => kind.kind === null)) stack.push(dep.pkg);
    }
  }
  return [...linked].map((id) => packages.get(id))
    .filter((pkg) => pkg.source !== null)
    .map((pkg) => ({
      name: pkg.name,
      version: pkg.version,
      license: (pkg.license ?? "").replaceAll("/", " OR "),
      dir: dirname(pkg.manifest_path),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

const answerCoreLicenseOut = resolve(output, "licenses/answer-core");
const existingAnswerCoreDir = await assertNotLinked(answerCoreLicenseOut);
if (existingAnswerCoreDir) await rm(answerCoreLicenseOut, { recursive: true, force: true });
const rustNoticeLines = [];
for (const crate of linkedRustCrates()) {
  if (!crate.license) throw new Error(`Rust crate ${crate.name} ${crate.version} declares no license.`);
  const files = (await readdir(crate.dir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^(?:licen[cs]e|copying|unlicense|notice)(?:[-.][\w.-]+)?$/iu.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (files.length === 0) throw new Error(`Rust crate ${crate.name} ${crate.version} (${crate.dir}) has no packaged license file.`);
  const relativeDir = `licenses/answer-core/${crate.name}-${crate.version}`;
  await mkdir(resolve(output, relativeDir), { recursive: true });
  for (const file of files) {
    const destination = resolve(output, relativeDir, file);
    await copyFile(resolve(crate.dir, file), destination);
    if ((await readFile(destination)).byteLength === 0) {
      throw new Error(`Packaged license file for Rust crate ${crate.name} ${crate.version} is empty: ${file}`);
    }
  }
  rustNoticeLines.push(`  ${crate.name} ${crate.version} (${crate.license}): ${relativeDir}/`);
}

const baseNotice = (await readFile(resolve(repositoryRoot, "NOTICE"), "utf8")).trimEnd();
const bundleNotice = `${baseNotice}\n\nBundled JavaScript third-party packages (derived from esbuild bundle metadata):\n${generatedNoticeLines.join("\n")}\n`
  + `\nRust crates linked into assets/answer-core/littlepress_answer_wasm_bg.wasm (derived from cargo metadata):\n${rustNoticeLines.join("\n")}\n`;
await writeFile(resolve(output, "NOTICE"), bundleNotice);

for (const version of AEGIS_UI_VERSIONS) {
  const aegisAssetOut = resolve(output, "assets/aegis-quickjs-ui", version);
  await mkdir(aegisAssetOut, { recursive: true });
  for (const file of AEGIS_UI_ASSETS) {
    await copyFile(
      fileURLToPath(import.meta.resolve(`@littlepress/aegis/assets/aegis-quickjs-ui/${version}/${file}`)),
      resolve(aegisAssetOut, file),
    );
  }
}
if (values.metafile) {
  await writeFile(resolve(values.metafile), `${JSON.stringify({ bundles: buildRecords }, null, 2)}\n`);
}
console.log(`Local DSH bundle: ${output}`);
