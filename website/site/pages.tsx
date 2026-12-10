import { DocsShell } from "@/components/docs/DocsShell";
import { docsSource } from "@/components/docs/source";
import { homeCopy } from "@/components/home/copy";
import { Home } from "@/components/home/home";
import { PagePath } from "@/lib/pagePath";
import type { Route } from "./routes.ts";

export { routes, type PageName, type Route } from "./routes.ts";

export function pageMeta(route: Route): { title: string; description: string } {
  if (route.page === "docs") {
    const locale = route.lang.startsWith("zh") ? "zh-Hans" : "en";
    const doc = docsSource.getPage(route.slugs, locale);
    const suffix = locale === "zh-Hans" ? "LittlePress 文档" : "LittlePress Docs";
    return {
      title: doc ? `${doc.data.title} — ${suffix}` : suffix,
      description:
        doc?.data.description ??
        (locale === "zh-Hans"
          ? "LittlePress 1.0/1.1 开源 Intelligent UI 官方文档。"
          : "Official LittlePress 1.0/1.1 documentation for Open Intelligent UI."),
    };
  }
  return homeCopy(route.lang).copy.meta;
}

export function Page(route: Route) {
  return (
    <PagePath.Provider value={route.path}>
      {route.page === "docs" ? (
        <DocsShell lang={route.lang} slugs={route.slugs} />
      ) : (
        <Home lang={route.lang} />
      )}
    </PagePath.Provider>
  );
}
