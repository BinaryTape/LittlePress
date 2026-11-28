// robots.txt and sitemap.xml as the build writes them (site/seo.ts): the public site is listed with
// the home page in both languages; a build without a public address asks search engines to stay away.
import assert from "node:assert/strict";
import { test } from "node:test";
import { robotsTxt, sitemapXml } from "../site/seo.ts";

test("the public site allows listing and points at its sitemap", () => {
  assert.equal(robotsTxt("https://littlepress.ai"), "User-Agent: *\nAllow: /\n\nSitemap: https://littlepress.ai/sitemap.xml\n");
  const sitemap = sitemapXml("https://littlepress.ai");
  for (const page of ["/en", "/zh-Hans"]) assert.match(sitemap, new RegExp(`<loc>https://littlepress.ai${page}</loc>`));
  assert.match(sitemap, /hreflang="zh-Hans" href="https:\/\/littlepress.ai\/zh-Hans"/);
  assert.doesNotMatch(sitemap, /\/demo/);
});

test("a private copy is not listed and has an empty sitemap", () => {
  assert.equal(robotsTxt(null), "User-Agent: *\nDisallow: /\n");
  assert.doesNotMatch(sitemapXml(null), /<url>/);
});
