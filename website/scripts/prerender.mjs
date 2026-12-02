// Writes the static site after `vite build` (browser bundle in dist/) and `vite build --ssr`
// (site/server.tsx in dist-server/): each home and docs page in every language as
// dist/<path>/index.html, plus _redirects (/ -> /en/, /docs -> /en/docs/), robots.txt, and
// sitemap.xml.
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

// / and /docs have no page of their own: the host answers them with an HTTP redirect from _redirects,
// so visitors never see an intermediate page. Do not write dist/index.html or dist/docs/index.html here:
// a static file at the same path can be served instead of the redirect.
writeFileSync(
  new URL("_redirects", dist),
  [
    "/ /en/ 302",
    "/docs /en/docs/ 302",
    "/docs/ /en/docs/ 302",
    // The old site's demo-request pages; keep shared links working.
    "/en/demo /en/ 301",
    "/en/demo/ /en/ 301",
    "/zh-Hans/demo /zh-Hans/ 301",
    "/zh-Hans/demo/ /zh-Hans/ 301",
    "",
  ].join("\n"),
);
rmSync(new URL("index.html", dist));

writeFileSync(new URL("robots.txt", dist), robotsTxt());
writeFileSync(new URL("sitemap.xml", dist), sitemapXml());
rmSync(server, { recursive: true, force: true });
console.log(`Prerendered ${routes.length} static routes into dist/`);
