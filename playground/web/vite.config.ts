import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import mdx from "fumadocs-mdx/vite";
import { ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { defineConfig, type Plugin, type ProxyOptions } from "vite";

// Keep package ownership separate while exposing one local workspace origin.
// /atlas-lab/ forwards to the Atlas data service (the catalogue page reads its API, demo styles
// and assets there). Browser tests and the preview dev set name theirs in LITTLEPRESS_ATLAS_TEST_URL.
const atlasLabOrigin = process.env.LITTLEPRESS_ATLAS_TEST_URL
  ? new URL(process.env.LITTLEPRESS_ATLAS_TEST_URL).origin
  : "http://127.0.0.1:8123";
// The page calls the Playground service on its own origin; this server forwards the calls.
// VITE_LITTLEPRESS_PLAYGROUND_URL: the Playground service (./scripts/dev.sh sets it).
const playgroundOrigin = new URL(process.env.VITE_LITTLEPRESS_PLAYGROUND_URL ?? "http://localhost:8200").origin;
// Preserve Host and browser request headers for the service's origin check. Never add a token.

/** A stopped service answers 502 with its name, rather than the dev server's empty 500. */
function unreachable(name: string, origin: string): ProxyOptions["configure"] {
  return (proxy) => {
    proxy.on("error", (_error, _request, response) => {
      if (!(response instanceof ServerResponse) || response.headersSent || response.writableEnded) return;
      response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" }).end(`${name} at ${origin} is not running.`);
    });
  };
}

const proxy: Record<string, ProxyOptions> = {
  "^/api(?:/|$)": {
    target: playgroundOrigin,
    changeOrigin: false,
    followRedirects: false,
    configure: unreachable("The Playground service", playgroundOrigin),
  },
  "^/atlas-lab(?:/|$)": {
    target: atlasLabOrigin,
    changeOrigin: false,
  },
};

// The linked renderer packages (ui-foundation, atlas) keep their own React 18 install for their
// tests. Without `dedupe` a production build gives their files that React and the app's files this
// one: two Reacts, and the Widget and Report previews render nothing (React error #525). The dev
// server hides it, since its dependency optimizer hands every file the app's React, so the build
// stops here if a second copy of React or ReactDOM ever gets in.
function oneReact(): Plugin {
  return {
    name: "littlepress:one-react",
    apply: "build",
    generateBundle(_options, bundle) {
      const copies = new Map<string, Set<string>>();
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const id of Object.keys(output.modules)) {
          const match = id.replace(/^\0/, "").split("?")[0].match(/^(.*\/node_modules\/(react|react-dom))\//);
          if (match) copies.set(match[2], (copies.get(match[2]) ?? new Set()).add(match[1]));
        }
      }
      for (const [name, roots] of copies) {
        if (roots.size > 1) this.error(`${name} is bundled ${roots.size} times: ${[...roots].join(", ")}`);
      }
    },
  };
}

// Resolve only the installed package's public asset export. Dev, preview, and build use
// identical bytes; sandboxed bootstrap requests need anonymous CORS for their SRI script.
function programAssets(): Plugin {
  const require = createRequire(import.meta.url);
  const names = ["example/neon-breaker.js", "example/neon-breaker-artifact.json", "example/neon-breaker-state.json", "example/snake.js", "example/snake-artifact.json", "example/snake-state.json", "manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js", "example/artifact.json", "example/relationships.js", "example/state.json", "example/city-walk-artifact.json", "example/city-walk.js", "example/city-walk-state.json", "example/media/coffee.png", "example/media/garden.png", "example/media/museum.png",
    // The `aegis-quickjs-ui` runtime, which runs the programs the assistant writes during a
    // conversation. Install 2.0.0 (frozen default), 2.1.0 (Host-authorized raster images) and
    // 2.2.0 (cinematic 3D scenes) and 2.3.0 (instanced meshes, reflections) side by side; `scene3d.js` is fetched only when a program draws in 3D, `three-stage.js` only when one draws with three.js itself.
    "aegis-quickjs-ui/manifest.json", "aegis-quickjs-ui/bootstrap.html", "aegis-quickjs-ui/bootstrap.js", "aegis-quickjs-ui/display.js", "aegis-quickjs-ui/worker.js", "aegis-quickjs-ui/scene3d.js",
    "aegis-quickjs-ui/2.0.0/manifest.json", "aegis-quickjs-ui/2.0.0/bootstrap.html", "aegis-quickjs-ui/2.0.0/bootstrap.js", "aegis-quickjs-ui/2.0.0/display.js", "aegis-quickjs-ui/2.0.0/worker.js", "aegis-quickjs-ui/2.0.0/scene3d.js",
    "aegis-quickjs-ui/2.1.0/manifest.json", "aegis-quickjs-ui/2.1.0/bootstrap.html", "aegis-quickjs-ui/2.1.0/bootstrap.js", "aegis-quickjs-ui/2.1.0/display.js", "aegis-quickjs-ui/2.1.0/worker.js", "aegis-quickjs-ui/2.1.0/scene3d.js",
    "aegis-quickjs-ui/2.2.0/manifest.json", "aegis-quickjs-ui/2.2.0/bootstrap.html", "aegis-quickjs-ui/2.2.0/bootstrap.js", "aegis-quickjs-ui/2.2.0/display.js", "aegis-quickjs-ui/2.2.0/worker.js", "aegis-quickjs-ui/2.2.0/scene3d.js",
    "aegis-quickjs-ui/2.3.0/manifest.json", "aegis-quickjs-ui/2.3.0/bootstrap.html", "aegis-quickjs-ui/2.3.0/bootstrap.js", "aegis-quickjs-ui/2.3.0/display.js", "aegis-quickjs-ui/2.3.0/worker.js", "aegis-quickjs-ui/2.3.0/scene3d.js", "aegis-quickjs-ui/2.3.0/three-stage.js"];
  const files = new Map(names.map(name => [name, require.resolve(`@littlepress/aegis/assets/${name}`)]));
  const serve = (server: { middlewares: { use: (handler: (request: { url?: string }, response: { setHeader: (name: string, value: string) => void; statusCode: number; end: (body?: Buffer) => void }, next: () => void) => void) => void } }) => {
    server.middlewares.use((request, response, next) => {
      const name = request.url?.split("?")[0].replace(/^\/program-assets\//, "");
      if (!request.url?.startsWith("/program-assets/") || !name) return next();
      const file = files.get(name);
      if (!file) { response.statusCode = 404; response.end(); return; }
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Content-Type", name.endsWith(".html") ? "text/html; charset=utf-8"
        : name.endsWith(".js") ? "text/javascript; charset=utf-8" : name.endsWith(".png") ? "image/png" : "application/json; charset=utf-8");
      response.end(readFileSync(file));
    });
  };
  return {
    name: "littlepress:installed-program-assets",
    configureServer: serve,
    configurePreviewServer: serve,
    generateBundle() {
      for (const [name, file] of files) this.emitFile({ type: "asset", fileName: `program-assets/${name}`, source: readFileSync(file) });
    },
  };
}

const installedAegisManifest = createRequire(import.meta.url).resolve("@littlepress/aegis/assets/manifest.json");
const programManifestSha256 = createHash("sha256").update(readFileSync(installedAegisManifest)).digest("hex");
const installedUiManifest = createRequire(import.meta.url).resolve("@littlepress/aegis/assets/aegis-quickjs-ui/2.0.0/manifest.json");
const uiProgramManifestSha256 = createHash("sha256").update(readFileSync(installedUiManifest)).digest("hex");
const installedUiManifest210 = createRequire(import.meta.url).resolve("@littlepress/aegis/assets/aegis-quickjs-ui/2.1.0/manifest.json");
const uiProgramManifest210Sha256 = createHash("sha256").update(readFileSync(installedUiManifest210)).digest("hex");
const installedUiManifest220 = createRequire(import.meta.url).resolve("@littlepress/aegis/assets/aegis-quickjs-ui/2.2.0/manifest.json");
const uiProgramManifest220Sha256 = createHash("sha256").update(readFileSync(installedUiManifest220)).digest("hex");
const installedUiManifest230 = createRequire(import.meta.url).resolve("@littlepress/aegis/assets/aegis-quickjs-ui/2.3.0/manifest.json");
const uiProgramManifest230Sha256 = createHash("sha256").update(readFileSync(installedUiManifest230)).digest("hex");

export default defineConfig({
  define: {
    __LP_PROGRAM_MANIFEST_SHA256__: JSON.stringify(programManifestSha256),
    __LP_UI_PROGRAM_MANIFEST_SHA256__: JSON.stringify(uiProgramManifestSha256),
    __LP_UI_PROGRAM_MANIFEST_210_SHA256__: JSON.stringify(uiProgramManifest210Sha256),
    __LP_UI_PROGRAM_MANIFEST_220_SHA256__: JSON.stringify(uiProgramManifest220Sha256),
    __LP_UI_PROGRAM_MANIFEST_230_SHA256__: JSON.stringify(uiProgramManifest230Sha256),
  },
  // Tailwind only reaches the tool's own page: previews adopt their own sheets inside a
  // shadow root (src/shared/preview), so Preflight and utilities never apply to them.
  // mdx() compiles the docs in content/docs; their collection is defined in src/docs/source.ts.
  plugins: [mdx(), react(), tailwindcss(), oneReact(), programAssets()],
  // shadcn/ui components import from "@/…"; tsconfig.json maps the same alias.
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) }, dedupe: ["react", "react-dom"] },
  server: { proxy },
  preview: { proxy },
});
