import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type ViteDevServer } from "vite";
import { answerFor } from "./site/address.ts";
import { routes } from "./site/routes.ts";

const root = fileURLToPath(new URL(".", import.meta.url));

/**
 * In development, answer each page address with the same document the build writes
 * (site/server.tsx `renderDocument`), so what you see locally is what is deployed. `/` forwards
 * to `/en`, as Caddy does on the hosted site.
 */
function pages(): Plugin {
  return {
    name: "littlepress-website-pages",
    configureServer(server: ViteDevServer) {
      server.middlewares.use(async (request, response, next) => {
        const answer = answerFor(request.url ?? "/", routes.map((route) => route.path));
        if (answer && "redirect" in answer) {
          response.writeHead(302, { Location: answer.redirect }).end();
          return;
        }
        if (!answer) return next();
        try {
          const site = await server.ssrLoadModule("/site/server.tsx");
          const route = site.routes.find((candidate: { path: string }) => candidate.path === answer.page);
          const template = await server.transformIndexHtml(answer.page, readFileSync(`${root}index.html`, "utf8"));
          response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(site.renderDocument(template, route));
        } catch (error) {
          server.ssrFixStacktrace(error as Error);
          next(error);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pages()],
  // Every page comes from `pages()`; an address that is not a page is a 404, not the bare template.
  appType: "mpa",
  resolve: { alias: { "@": root } },
  // The website's build-time addresses (lib/env.ts). Not `VITE_`: the local launcher sets those for the Playground.
  envPrefix: "PUBLIC_",
  // Hashed build output gets its own folder name, apart from the app's `/assets/` (Caddyfile caches both for a year).
  build: { assetsDir: "_assets" },
  server: { port: 5176, strictPort: true },
});
