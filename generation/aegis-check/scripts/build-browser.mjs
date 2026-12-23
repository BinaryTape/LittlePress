// `pnpm run build:browser -- <outDir>`: bundles the Aegis UI checker for a web view.
//
// Writes <outDir>/check.js (an ES module that sets globalThis.littlepressAegisCheck), the two oxc
// WASI binaries it fetches next to itself, index.html that loads it, and the aegis-quickjs-ui
// runtime manifests it checks against (runtime/<version>/manifest.json) so the Host can pin them.
// The bundle uses the browser entries of oxc over their wasm32-wasip1 builds, as the DSH plugin
// does in Node (integrations/typescript/plugins/dsh/scripts/build.mjs).
//
// Limit: `node:fs` is not available, so the 2.1.0 manifest's image limits are not read and the
// trial runs without them (`manifestImageLimits` returns null); the runtime still enforces them.
import { build } from "esbuild";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(process.argv.filter((arg) => arg !== "--")[2] ?? resolve(root, "build/browser"));
const require = createRequire(resolve(root, "package.json"));
const packageDir = (name) => dirname(require.resolve(`${name}/package.json`));
const parserWasi = packageDir("@oxc-parser/binding-wasm32-wasip1");
const transformWasi = packageDir("@oxc-transform/binding-wasm32-wasip1");
const RUNTIME_VERSIONS = ["2.0.0", "2.1.0", "2.2.0", "2.3.0"];

const nodeShims = {
  name: "node-shims",
  setup(context) {
    context.onResolve({ filter: /^node:(fs|perf_hooks)$/ }, (args) => ({ path: args.path, namespace: "node-shim" }));
    context.onLoad({ filter: /.*/, namespace: "node-shim" }, (args) => ({
      contents: args.path === "node:perf_hooks"
        ? "export const performance = globalThis.performance;"
        : "const unavailable = () => { throw new Error('node:fs is not available in the browser'); };\nexport default { readFileSync: unavailable };",
      loader: "js",
    }));
  },
};

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: [resolve(root, "src/aegis-ui/browser.ts")],
  outfile: resolve(out, "check.js"),
  bundle: true,
  minify: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  plugins: [nodeShims],
  alias: {
    "oxc-parser": resolve(packageDir("oxc-parser"), "src-js/wasm.js"),
    "oxc-transform": resolve(packageDir("oxc-transform"), "browser.js"),
    "@oxc-parser/binding-wasm32-wasip1": resolve(parserWasi, "parser.wasip1-browser.js"),
    "@oxc-transform/binding-wasm32-wasip1": resolve(transformWasi, "transform.wasip1-browser.js"),
  },
  logLevel: "warning",
});
await copyFile(resolve(parserWasi, "parser.wasm32-wasip1.wasm"), resolve(out, "parser.wasm32-wasip1.wasm"));
await copyFile(resolve(transformWasi, "transform.wasm32-wasip1.wasm"), resolve(out, "transform.wasm32-wasip1.wasm"));
// What a Host that writes programs itself asks the model with: the guide, then the rules for a
// program written into a conversation, and what is said with a request while three.js is on (the
// Playground's Aegis Live reads the same files).
await mkdir(resolve(out, "guide"), { recursive: true });
for (const name of ["authoring-guide.md", "live-program-rules.md", "live-scene-rule.md"]) {
  await copyFile(resolve(root, "src/aegis-ui", name), resolve(out, "guide", name));
}
// The guide for programs that may draw with three.js: the scene guide in place of the guide's own
// section under the same heading, as the Playground service puts it together.
const guide = await readFile(resolve(root, "src/aegis-ui/authoring-guide.md"), "utf8");
const scene = await readFile(resolve(root, "src/aegis-ui/three-scene-guide.md"), "utf8");
const heading = scene.split("\n", 1)[0];
const start = guide.indexOf(`\n${heading}\n`) + 1;
if (!heading.startsWith("## ") || start === 0) throw new Error(`the authoring guide has no section ${JSON.stringify(heading)}`);
const end = guide.indexOf("\n## ", start);
await writeFile(resolve(out, "guide", "scene-authoring-guide.md"),
  guide.slice(0, start) + scene.replace(/\n+$/, "") + (end >= 0 ? `\n${guide.slice(end)}` : "\n"));
for (const version of RUNTIME_VERSIONS) {
  await mkdir(resolve(out, "runtime", version), { recursive: true });
  const manifest = require.resolve(`@littlepress/aegis/assets/aegis-quickjs-ui/${version}/manifest.json`);
  await copyFile(manifest, resolve(out, "runtime", version, "manifest.json"));
}
await writeFile(resolve(out, "index.html"), '<!doctype html><meta charset="utf-8"><script type="module" src="./check.js"></script>\n');
console.log(`Built the browser Aegis UI checker in ${out}`);
