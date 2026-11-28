import { homeCopy } from "@/components/home/copy";
import { Home } from "@/components/home/home";
import { PagePath } from "@/lib/pagePath";
import type { Route } from "./routes.ts";

export { routes, type PageName, type Route } from "./routes.ts";

/** A page's title and description, from its own copy. */
export function pageMeta({ lang }: Route): { title: string; description: string } {
  return homeCopy(lang).copy.meta;
}

export function Page({ lang, path }: Route) {
  return (
    <PagePath.Provider value={path}>
      <Home lang={lang} />
    </PagePath.Provider>
  );
}
