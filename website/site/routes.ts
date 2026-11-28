import { languages } from "../lib/languages.ts";

/**
 * The site's pages: the home page, in every language. The build renders each (site/server.tsx,
 * scripts/prerender.mjs), the dev server answers each address (vite.config.ts), and the browser
 * hydrates the same tree (site/client.tsx).
 */
export type PageName = "home";
export type Route = { page: PageName; lang: string; path: string };

export const routes: Route[] = languages.map((lang) => ({ page: "home" as const, lang, path: `/${lang}` }));
