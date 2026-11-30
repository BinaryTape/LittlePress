// Builds dist/main.js (the server, with the private LP-MDX compiler bundled in, so npm never resolves
// @littlepress/generation-answer) and dist/view.html (the ui:// view: one self-contained HTML file
// with the Web renderer, React, the ext-apps bridge and the renderer styles inlined).
import { build } from "esbuild";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(packageRoot, "dist");
const requireHere = createRequire(resolve(packageRoot, "package.json"));
const debug = process.argv.includes("--debug");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await build({
  absWorkingDir: packageRoot,
  entryPoints: ["src/main.ts"],
  outfile: resolve(out, "main.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  minifySyntax: !debug,
  minifyWhitespace: !debug,
  sourcemap: debug ? "linked" : false,
  // Bundled CommonJS dependencies call require(); give the ESM output one.
  banner: { js: '#!/usr/bin/env node\nimport { createRequire as __lpRequire } from "node:module"; const require = __lpRequire(import.meta.url);' },
  // The Aegis checker is never loaded: the server passes its own script checker (script blocks are cut).
  external: ["@littlepress/generation-aegis-check", "@littlepress/generation-aegis-check/*", "@littlepress/generation-math-typeset"],
  logLevel: "warning",
});

const view = await build({
  absWorkingDir: packageRoot,
  entryPoints: ["src/view/view.tsx"],
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  target: "es2022",
  jsx: "automatic",
  minify: !debug,
  define: { "process.env.NODE_ENV": '"production"' },
  // The linked renderer has its own React in its workspace; draw with one copy, this package's.
  plugins: [{
    name: "one-react",
    setup(builder) {
      builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, ({ path }) => ({ path: requireHere.resolve(path) }));
    },
  }],
  metafile: true,
  logLevel: "warning",
});
if (process.argv.includes("--metafile")) await writeFile(resolve(out, "view.meta.json"), JSON.stringify(view.metafile));
const css = await readFile(fileURLToPath(import.meta.resolve("@littlepress/web/styles.css")), "utf8");
const script = view.outputFiles[0].text.replaceAll("</script", "<\\/script");
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>LittlePress card</title>
<style>${css}</style>
<style>html,body{margin:0;padding:0;background:transparent}#root{padding:4px 0}.lp-action-feedback[data-action-status=succeeded]{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}.lp-mcp-text{white-space:pre-wrap;font:14px/1.5 var(--font-sans,system-ui,sans-serif);color:var(--color-text-primary,CanvasText);padding:8px 12px}</style>
</head>
<body>
<div id="root"></div>
<script>${script}</script>
</body>
</html>
`;
await writeFile(resolve(out, "view.html"), html);

const size = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;
const main = await readFile(resolve(out, "main.js"));
console.log(`dist/main.js ${size(main.length)} (gzip ${size(gzipSync(main).length)})`);
console.log(`dist/view.html ${size(Buffer.byteLength(html))} (gzip ${size(gzipSync(html).length)}); renderer CSS ${size(Buffer.byteLength(css))}`);
