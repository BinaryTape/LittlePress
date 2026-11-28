// Writes the static site after `vite build` (browser bundle in dist/) and `vite build --ssr`
// (site/server.tsx in dist-server/): each page in every language as dist/<path>/index.html, from
// the built index.html template, plus robots.txt and sitemap.xml. The dev server renders pages with
// the same `renderDocument` (vite.config.ts).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const dist = new URL("../dist/", import.meta.url);
const server = new URL("../dist-server/", import.meta.url);
const { routes, renderDocument, robotsTxt, sitemapXml } = await import(new URL("server.js", server));

const template = readFileSync(new URL("index.html", dist), "utf8");
for (const route of routes) {
  const folder = new URL(`.${route.path}/`, dist);
  mkdirSync(folder, { recursive: true });
  writeFileSync(new URL("index.html", folder), renderDocument(template, route));
}
// "/" is answered by Caddy with a redirect to /en. A static host without that rule gets this small
// page instead, which moves on to the English home page.
writeFileSync(new URL("index.html", dist), '<!doctype html>\n<meta charset="utf-8" />\n<meta http-equiv="refresh" content="0; url=/en" />\n<title>LittlePress</title>\n<a href="/en">LittlePress</a>\n');
writeFileSync(new URL("robots.txt", dist), robotsTxt());
writeFileSync(new URL("sitemap.xml", dist), sitemapXml());
rmSync(server, { recursive: true, force: true });
