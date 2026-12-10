import docRoutesJson from "../lib/doc-routes.generated.json" with { type: "json" };
import { languages } from "../lib/languages.ts";

export type PageName = "home" | "docs";

export type HomeRoute = { page: "home"; lang: string; path: string };
export type DocsRoute = { page: "docs"; lang: string; path: string; slugs: string[] };
export type Route = HomeRoute | DocsRoute;

const homeRoutes: HomeRoute[] = languages.map((lang) => ({
  page: "home" as const,
  lang,
  path: `/${lang}`,
}));

const docsRoutes: DocsRoute[] = docRoutesJson as DocsRoute[];

export const routes: Route[] = [...homeRoutes, ...docsRoutes];
