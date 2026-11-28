import { Check, Copy } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useUiText } from "../shared/useInterfaceLanguage";
import { WorkspaceRail } from "../shared/WorkspaceChrome";
import "./docs.css";
import { DocsNavigation } from "./DocsNavigation";
import { docsComponents } from "./mdx";
import { docsHome, docsSource, type DocsPage } from "./source";

/*
 * The integration guide has a page and search rail and, above 1200 px, its own content outline.
 * Guides are in English. Workspace controls follow the interface language.
 */

/** The heading id the address names after `#`, or "" (a malformed one names nothing). */
function namedHeading(): string {
  try {
    return decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return "";
  }
}

function CopyMarkdown({ page }: { page: DocsPage }) {
  const t = useUiText();
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={async () => {
        try {
          const text = await page.data.getText("processed");
          await navigator.clipboard.writeText(`# ${page.data.title}\n\n${page.data.description ?? ""}\n\n${text}`);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        } catch {
          // Clipboard refused: nothing to show.
        }
      }}
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {copied ? t("Copied", "已复制") : t("Copy Markdown", "复制 Markdown")}
    </Button>
  );
}

function PageContents({ page, lang }: { page: DocsPage; lang: string }) {
  const t = useUiText();
  const [active, setActive] = useState<string | null>(null);
  const toc = page.data.toc;
  useEffect(() => {
    const headings = toc.map((item) => document.getElementById(item.url.slice(1))).filter((element): element is HTMLElement => element !== null);
    if (!headings.length) return;
    const update = () => {
      const root = document.documentElement;
      const scrollable = root.scrollHeight > window.innerHeight + 1;
      if (!scrollable || window.scrollY + window.innerHeight >= root.scrollHeight - 2) {
        // At the bottom, the last sections cannot scroll up to the top, and on a page too short to
        // scroll none can: the one the address names counts when it is in view; otherwise the last
        // one at the bottom, or the first on a page that does not scroll.
        const id = namedHeading();
        const named = headings.find((heading) => heading.id === id);
        const top = named?.getBoundingClientRect().top ?? -1;
        setActive(named && top >= 0 && top < window.innerHeight ? named.id : (scrollable ? headings[headings.length - 1] : headings[0]).id);
        return;
      }
      // Otherwise the section being read: the last heading within 64 px of the top. A link to a
      // heading stops it 24 px from the top (scroll-mt-6 in mdx.tsx).
      let current = headings[0].id;
      for (const heading of headings) if (heading.getBoundingClientRect().top <= 64) current = heading.id;
      setActive(current);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    // A link to a heading the page cannot scroll to changes the address but not the scroll.
    window.addEventListener("hashchange", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("hashchange", update);
    };
  }, [toc]);
  if (!toc.length) return null;
  return (
    <nav className="sticky top-8 grid gap-1 text-[13px]" aria-label={t("On this page", "本页内容")}>
      <p className="mb-1 font-medium text-ink">{t("On this page", "本页内容")}</p>
      {toc.map((item) => (
        <a
          key={item.url}
          href={item.url}
          lang={lang}
          aria-current={active === item.url.slice(1) ? "location" : undefined}
          className="border-l border-border py-1 text-ink-muted transition-colors hover:text-ink aria-[current=location]:border-ink aria-[current=location]:text-ink"
          style={{ paddingLeft: (item.depth - 1) * 12 }}
        >
          {item.title}
        </a>
      ))}
    </nav>
  );
}

export function DocsApp({ path }: { path: string }) {
  const t = useUiText();
  const lang = "en";
  const slugs = path.replace(/^\/docs\/?/, "").split("/").filter(Boolean);
  const page = docsSource.getPage(slugs, lang);
  const tree = useMemo(() => docsSource.getPageTree(lang), [lang]);
  const components = useMemo(() => (page ? docsComponents(page) : null), [page]);
  const rail = useRef<HTMLElement>(null);

  // A new page starts at its top, or at the heading its address names.
  useEffect(() => {
    const target = window.location.hash ? document.getElementById(namedHeading()) : null;
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [path]);

  // The tab names the page while the docs are open, and the app's own title comes back after.
  useEffect(() => {
    const appTitle = document.title;
    return () => { document.title = appTitle; };
  }, []);
  useEffect(() => {
    document.title = page ? `${page.data.title} · ${t("LittlePress Docs", "LittlePress 文档")}` : t("LittlePress Docs", "LittlePress 文档");
  }, [page, t]);

  // The compiled page's MDX types are built against another copy of @types/react (the one the
  // linked Foundation packages install), so its props are named here, where it is drawn.
  const Body = page?.data.body as ((props: { components: object }) => ReactNode) | undefined;
  return (
    <div className="grid min-h-workspace grid-cols-[260px_minmax(0,1fr)] narrow:grid-cols-1">
      <WorkspaceRail
        label={t("Docs", "文档")}
        className="border-r border-border bg-rail wide:sticky wide:top-0 wide:h-dvh wide:self-start wide:overflow-y-auto"
        railRef={rail}
        // The narrow window's menu opens on the page being read, not in the search box (which
        // would bring up a phone's keyboard).
        initialFocus={() => rail.current?.querySelector<HTMLElement>("a[aria-current='page']") ?? rail.current?.querySelector<HTMLElement>("nav a") ?? null}
      >
        <DocsNavigation tree={tree} lang={lang} current={page?.url ?? ""} />
      </WorkspaceRail>
      <main className="min-w-0 px-12 pt-12 pb-24 narrow:px-5 narrow:pt-8">
        <div className="mx-auto flex max-w-[1060px] items-start gap-12">
          {page && Body && components ? (
            <article className="docs-article min-w-0 max-w-[760px] flex-1" lang={lang}>
              <h1 className="text-[34px] leading-tight font-semibold tracking-tight text-ink narrow:text-[28px]">{page.data.title}</h1>
              {page.data.description ? <p className="mt-3 text-[17px] leading-relaxed text-ink-soft">{page.data.description}</p> : null}
              <div className="mt-5 border-b border-border pb-6">
                <CopyMarkdown page={page} />
              </div>
              <Body components={components} />
            </article>
          ) : (
            <div className="grid max-w-[560px] gap-3 pt-10">
              <h1 className="text-[28px] font-semibold tracking-tight">{t("This page does not exist.", "没有这一页。")}</h1>
              <a href={docsHome} className="text-ink underline underline-offset-4">{t("Go to the docs' first page", "回到文档首页")}</a>
            </div>
          )}
          {page ? (
            <aside className="w-[200px] shrink-0 self-stretch [@media(max-width:1200px)]:hidden">
              <PageContents page={page} lang={lang} />
            </aside>
          ) : null}
        </div>
      </main>
    </div>
  );
}
