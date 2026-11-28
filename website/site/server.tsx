import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { Page, pageMeta, routes, type Route } from "./pages";

export { routes };
export { robotsTxt, sitemapXml } from "./seo";

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
// Inside <script type="application/json">, only "</" can end the element early.
const jsonInHtml = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * One page as a complete document: the Vite HTML template (index.html, with the built or dev
 * asset tags) with the page's language, title, description, rendered body and route filled in.
 * The build (scripts/prerender.mjs) and the dev server (vite.config.ts) both call this.
 */
export function renderDocument(template: string, route: Route): string {
  const { title, description } = pageMeta(route);
  const head = `<title>${escapeHtml(title)}</title>\n    <meta name="description" content="${escapeHtml(description)}" />`;
  const body = renderToString(<StrictMode><Page {...route} /></StrictMode>);
  return template
    .replace("<html>", `<html lang="${route.lang}">`)
    .replace("<!--page-head-->", head)
    .replace("<!--page-body-->", body)
    .replace("<!--page-route-->", `<script type="application/json" id="lp-route">${jsonInHtml(route)}</script>`);
}
