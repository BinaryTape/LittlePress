import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFile, writeFile, copyFile } from "node:fs/promises";
const root = new URL("../", import.meta.url);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const common = { absWorkingDir: root.pathname, bundle: true, write: false, minify: true, platform: "browser", format: "iife", target: "es2022", legalComments: "inline" };
const worker = (await build({ ...common, entryPoints: ["src/graph/program/worker.ts"] })).outputFiles[0].text;
const runner = (await build({ ...common, entryPoints: ["src/graph/program/runner.ts"], define: { RUNTIME_WORKER_SOURCE: JSON.stringify(worker) } })).outputFiles[0].text;
const shell = await readFile(new URL("src/graph/program/frame.html", root), "utf8");
const document = shell.replace("<!--PROGRAM_SCRIPT-->", () => `<script nonce="lp-fixed-graph">${runner.replace(/<\/script/gi, "<\\/script")}</script>`);
const schema = await readFile(new URL("../../../contracts/schema/program-graph-bridge.json", root));
const manifest = { id: "littlepress.relationship-graph", version: "1.0.0", engine: "quickjs-emscripten@0.32.0", files: { "runner.html": digest(document), "worker.js": digest(worker), "bridge.schema.json": digest(schema) } };
const manifestBytes = JSON.stringify(manifest) + "\n";
const reference = { id: manifest.id, version: manifest.version, manifest_sha256: digest(manifestBytes) };
await writeFile(new URL("dist/graph/program/assets.js", root), `// Built from fixed owner sources. Never insert program text here.\nexport const runtimeDocument = ${JSON.stringify(document)};\nexport const relationshipGraphRuntime = Object.freeze(${JSON.stringify(reference)});\n`);
await copyFile(new URL("src/graph/program/assets.d.ts", root), new URL("dist/graph/program/assets.d.ts", root));
await writeFile(new URL("dist/graph/program/runtime-manifest.json", root), manifestBytes);
await writeFile(new URL("dist/graph/program/runner.html", root), document);
await writeFile(new URL("dist/graph/program/worker.js", root), worker);
await writeFile(new URL("dist/graph/program/bridge.schema.json", root), schema);
// Bundle the optional entry's existing admission implementation, keeping ordinary Hosts standalone.
await build({ absWorkingDir: root.pathname, entryPoints: ["dist/internal/relationship-graph.js"],
  outfile: "dist/internal/relationship-graph.js", allowOverwrite: true, bundle: true,
  platform: "browser", format: "esm", target: "es2022", external: ["react"], legalComments: "inline" });
for (const [name, source] of [
  ["QUICKJS-EMSCRIPTEN-LICENSE.txt", "quickjs-emscripten-core/LICENSE"],
  ["QUICKJS-VARIANT-LICENSE.txt", "@jitl/quickjs-singlefile-browser-release-sync/LICENSE"],
]) await copyFile(new URL(`node_modules/${source}`, root), new URL(`licenses/${name}`, root));
