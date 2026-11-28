import { languages } from "../lib/languages.ts";
import { publicSiteUrl } from "../lib/siteUrl.ts";

/** The public pages, each in every language, with the other languages as alternates. */
const pages = [""] as const;

/**
 * `/robots.txt`. The public website may be listed, with its sitemap; a build without a public
 * address (a private or on-premises copy) asks search engines to stay away. The app and API
 * hosts answer their own robots.txt from Caddy and are never listed.
 */
export function robotsTxt(site = publicSiteUrl()): string {
  if (!site) return "User-Agent: *\nDisallow: /\n";
  return `User-Agent: *\nAllow: /\n\nSitemap: ${site}/sitemap.xml\n`;
}

/** `/sitemap.xml`. A private copy has no public pages to list (its robots.txt disallows everything). */
export function sitemapXml(site = publicSiteUrl()): string {
  const urls = site
    ? pages.flatMap((page) => languages.map((lang) => {
      const alternates = languages.map((other) => `<xhtml:link rel="alternate" hreflang="${other}" href="${site}/${other}${page}" />`).join("\n");
      return `<url>\n<loc>${site}/${lang}${page}</loc>\n${alternates}\n</url>`;
    }))
    : [];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join("\n")}\n</urlset>\n`;
}
