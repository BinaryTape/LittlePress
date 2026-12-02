"use client";

import type { Node, Root } from "fumadocs-core/page-tree";
import { Check, Copy, Menu, Search, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { docsComponents, DocsLangProvider } from "./mdx";
import { docsSource, type DocsPage } from "./source";

const GITHUB_URL = "https://github.com/BinaryTape/LittlePress";

type Hit = { href: string; title: string; heading?: string; passage?: string };

function plain(text: string): string {
  return text.replace(/\\(.)/g, "$1").replace(/\*\*|`/g, "");
}

function around(text: string, word: string): string {
  const start = Math.max(0, text.toLowerCase().indexOf(word) - 24);
  const end = Math.min(text.length, start + 115);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

function searchPages(pages: DocsPage[], query: string): Hit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const has = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  const titles: Hit[] = [];
  const headings: Hit[] = [];
  const passages: Hit[] = [];
  for (const page of pages) {
    const title = page.data.title;
    const { headings: pageHeadings, contents } = page.data.structuredData;
    const titleFound = has(`${title} ${page.data.description ?? ""}`);
    if (titleFound) titles.push({ href: page.url, title });
    const texts = new Map<string, string[]>();
    for (const c of contents) {
      const section = c.heading ?? "";
      texts.set(section, [...(texts.get(section) ?? []), plain(c.content)]);
    }
    for (const section of ["", ...pageHeadings.map((h) => h.id)]) {
      const name = section ? plain(pageHeadings.find((h) => h.id === section)?.content ?? "") : undefined;
      const href = section ? `${page.url}#${section}` : page.url;
      if (name && has(name)) {
        headings.push({ href, title, heading: name });
        continue;
      }
      if (!section && titleFound) continue;
      const body = texts.get(section) ?? [];
      if (!has(`${name ?? ""} ${body.join(" ")}`)) continue;
      const word = words.find((each) => body.some((t) => t.toLowerCase().includes(each)));
      const text = word ? body.find((t) => t.toLowerCase().includes(word)) : undefined;
      passages.push({ href, title, heading: name, passage: text && word ? around(text, word) : undefined });
    }
  }
  return [...titles, ...headings, ...passages].slice(0, 12);
}

function flattenPages(nodes: Node[]): { name: ReactNode; url: string }[] {
  const out: { name: ReactNode; url: string }[] = [];
  for (const node of nodes) {
    if (node.type === "page") out.push({ name: node.name, url: node.url });
    else if (node.type === "folder") out.push(...flattenPages(node.children));
  }
  return out;
}

function TreeList({
  nodes,
  currentUrl,
  onPick,
}: {
  nodes: Node[];
  currentUrl: string;
  onPick?: () => void;
}) {
  return (
    <>
      {nodes.map((node, i) => {
        if (node.type === "separator") {
          return (
            <p
              key={`sep-${i}`}
              className="mt-5 mb-1.5 px-3 text-xs font-semibold tracking-wide text-slate-500 uppercase first:mt-2"
            >
              {node.name}
            </p>
          );
        }
        if (node.type === "folder") {
          return (
            <div key={`folder-${i}`}>
              <p className="mt-5 mb-1.5 px-3 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                {node.name}
              </p>
              <TreeList nodes={node.children} currentUrl={currentUrl} onPick={onPick} />
            </div>
          );
        }
        const selected = node.url === currentUrl;
        return (
          <a
            key={node.url}
            href={node.url}
            onClick={onPick}
            aria-current={selected ? "page" : undefined}
            className={`flex min-h-[38px] items-center rounded-xl px-3 py-1.5 text-[14.5px] transition-colors ${
              selected
                ? "bg-blue-50 font-semibold text-blue-800"
                : "text-slate-700 hover:bg-slate-100 hover:text-slate-950"
            }`}
          >
            {node.name}
          </a>
        );
      })}
    </>
  );
}

function CopyMarkdownButton({ page, zh }: { page: DocsPage; zh: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          const text = await page.data.getText("processed");
          await navigator.clipboard.writeText(
            `# ${page.data.title}\n\n${page.data.description ?? ""}\n\n${text}`,
          );
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        } catch {
          // Ignore clipboard refusal
        }
      }}
      className="inline-flex min-h-[38px] cursor-pointer items-center gap-2 rounded-full border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 transition hover:border-slate-500 hover:text-slate-950"
    >
      {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
      <span>{copied ? (zh ? "已复制 Markdown" : "Copied Markdown") : zh ? "复制 Markdown" : "Copy Markdown"}</span>
    </button>
  );
}

function OnThisPage({ page, zh }: { page: DocsPage; zh: boolean }) {
  const toc = page.data.toc;
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const headings = toc
      .map((item) => document.getElementById(item.url.slice(1)))
      .filter((el): el is HTMLElement => el !== null);
    if (!headings.length) return;
    const update = () => {
      let current = headings[0]!.id;
      for (const h of headings) {
        if (h.getBoundingClientRect().top <= 112) current = h.id;
      }
      setActive(current);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, [toc]);

  if (!toc.length) return null;
  return (
    <nav className="sticky top-24 grid gap-1 text-[13.5px]" aria-label={zh ? "本页内容" : "On this page"}>
      <p className="mb-2 font-semibold text-slate-950">{zh ? "本页内容" : "On this page"}</p>
      {toc.map((item) => {
        const isCurrent = active === item.url.slice(1);
        return (
          <a
            key={item.url}
            href={item.url}
            aria-current={isCurrent ? "location" : undefined}
            className={`border-l-2 py-1 transition-colors ${
              isCurrent
                ? "border-blue-600 font-medium text-blue-800"
                : "border-slate-200 text-slate-600 hover:border-slate-400 hover:text-slate-950"
            }`}
            style={{ paddingLeft: Math.max(12, (item.depth - 1) * 12) }}
          >
            {item.title}
          </a>
        );
      })}
    </nav>
  );
}

export function DocsShell({ lang, slugs }: { lang: string; slugs: string[] }) {
  const locale = lang.startsWith("zh") ? "zh-Hans" : "en";
  const zh = locale === "zh-Hans";
  const otherLocale = zh ? "en" : "zh-Hans";

  const page = docsSource.getPage(slugs, locale);
  const tree: Root = useMemo(() => docsSource.getPageTree(locale), [locale]);
  const allPages = useMemo(() => docsSource.getPages(locale), [locale]);
  const flatOrder = useMemo(() => flattenPages(tree.children), [tree]);
  const components = useMemo(() => (page ? docsComponents(page) : null), [page]);

  const [query, setQuery] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const hits = useMemo(() => searchPages(allPages, query), [allPages, query]);

  const otherPage = docsSource.getPage(slugs, otherLocale);
  const switchLangHref = otherPage ? otherPage.url : `/${otherLocale}/docs`;
  const homeHref = `/${locale}`;

  const currentIndex = page ? flatOrder.findIndex((p) => p.url === page.url) : -1;
  const prevPage = currentIndex > 0 ? flatOrder[currentIndex - 1] : null;
  const nextPage = currentIndex >= 0 && currentIndex < flatOrder.length - 1 ? flatOrder[currentIndex + 1] : null;

  const Body = page?.data.body as ((props: { components: object }) => ReactNode) | undefined;

  const sidebarContent = (onPick?: () => void) => (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <Search
          size={16}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate-400"
        />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={zh ? "搜索文档…" : "Search docs…"}
          aria-label={zh ? "搜索文档" : "Search docs"}
          className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white py-2 pr-3 pl-10 text-base text-slate-900 placeholder:text-slate-500 focus:border-blue-600 focus:outline-none sm:text-sm"
        />
      </div>

      {query.trim() ? (
        hits.length ? (
          <ul className="mt-2 grid gap-1" aria-label={zh ? "搜索结果" : "Search results"}>
            {hits.map((hit) => (
              <li key={hit.href}>
                <a
                  href={hit.href}
                  onClick={() => {
                    setQuery("");
                    onPick?.();
                  }}
                  className="grid rounded-xl px-3 py-2 text-sm text-slate-700 hover:bg-slate-100 hover:text-slate-950"
                >
                  <span className="truncate font-semibold text-slate-950">{hit.heading ?? hit.title}</span>
                  {hit.passage ? (
                    <span className="line-clamp-2 text-xs text-slate-600">{hit.passage}</span>
                  ) : hit.heading ? (
                    <span className="truncate text-xs text-slate-500">{hit.title}</span>
                  ) : null}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-3 py-3 text-sm text-slate-500">{zh ? "没有找到相关内容。" : "Nothing found."}</p>
        )
      ) : (
        <nav aria-label={zh ? "文档目录" : "Docs navigation"} className="mt-1 grid gap-0.5">
          <TreeList nodes={tree.children} currentUrl={page?.url ?? ""} onPick={onPick} />
        </nav>
      )}
    </div>
  );

  return (
    <DocsLangProvider lang={locale}>
      <div className="min-h-screen bg-[#f6f8fc] text-slate-950">
        <a
          href="#docs-main"
          className="visually-hidden fixed top-4 left-4 z-50 rounded-full bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white shadow-lg"
        >
          {zh ? "跳到文档正文" : "Skip to docs content"}
        </a>

        {/* Shared Sticky Glass Header */}
        <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/88 backdrop-blur-xl">
          <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-5 py-3.5 sm:px-6">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setDrawerOpen((v) => !v)}
                aria-label={zh ? "打开文档目录" : "Toggle docs menu"}
                aria-expanded={drawerOpen}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-800 lg:hidden"
              >
                {drawerOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
              </button>

              <a href={homeHref} className="flex items-center gap-2.5">
                <img src="/brand/logo.svg" alt="" width={28} height={28} className="h-7 w-7" />
                <span className="text-lg font-bold tracking-tight text-slate-950">LittlePress</span>
              </a>

              <span aria-hidden="true" className="text-slate-300">/</span>
              <a href={`/${locale}/docs`} className="text-sm font-semibold text-blue-700">
                {zh ? "文档" : "Docs"}
              </a>
            </div>

            <nav aria-label={zh ? "站点导航" : "Site navigation"} className="hidden items-center gap-6 md:flex">
              <a href={homeHref} className="text-sm font-medium text-slate-700 hover:text-slate-950">
                {zh ? "首页" : "Home"}
              </a>
              <a href={`${homeHref}#aegis`} className="text-sm font-medium text-slate-700 hover:text-slate-950">
                {zh ? "Aegis 3D 沙箱" : "Aegis 3D"}
              </a>
              <a href={`${homeHref}#showcase`} className="text-sm font-medium text-slate-700 hover:text-slate-950">
                {zh ? "真实用例" : "Showcase"}
              </a>
              <a href={`/${locale}/docs`} aria-current="page" className="text-sm font-semibold text-slate-950">
                {zh ? "文档" : "Docs"}
              </a>
            </nav>

            <div className="flex items-center gap-2.5">
              <a
                href={switchLangHref}
                aria-label={zh ? "Switch language to English" : "切换到中文文档"}
                title={zh ? "Switch to English" : "切换到中文文档"}
                className="lp-spring-btn inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-800 hover:border-slate-500 hover:text-slate-950"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-5 w-5"
                >
                  <circle cx="12" cy="12" r="10" />
                  <path d="M2 12h20" />
                  <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                </svg>
              </a>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer"
                aria-label="GitHub"
                title="GitHub"
                className="lp-spring-btn inline-flex h-10 w-10 items-center justify-center rounded-full bg-slate-950 text-white hover:bg-slate-800"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 fill-current">
                  <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.09.68-.22.68-.49 0-.24-.01-1.05-.01-1.9-2.78.62-3.37-1.21-3.37-1.21-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.27 10.27 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z" />
                </svg>
              </a>
            </div>
          </div>
        </header>

        {/* Mobile Drawer */}
        {drawerOpen ? (
          <div className="border-b border-slate-200 bg-white px-5 py-4 shadow-md lg:hidden">
            {sidebarContent(() => setDrawerOpen(false))}
          </div>
        ) : null}

        {/* 3-Column Docs Reader */}
        <div className="mx-auto grid max-w-[1440px] grid-cols-1 lg:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)_220px]">
          <aside className="hidden border-r border-slate-200/80 bg-white/70 px-4 py-6 lg:sticky lg:top-[69px] lg:block lg:h-[calc(100dvh-69px)] lg:overflow-y-auto">
            {sidebarContent()}
          </aside>

          <main id="docs-main" tabIndex={-1} className="min-w-0 px-5 py-10 outline-none sm:px-10 lg:px-14 lg:py-12">
            <div className="mx-auto max-w-[780px]">
              {page && Body && components ? (
                <article className="rounded-3xl border border-slate-200/90 bg-white p-6 shadow-xs sm:p-10">
                  <h1 className="text-3xl font-extrabold tracking-tight text-slate-950 sm:text-4xl">
                    {page.data.title}
                  </h1>
                  {page.data.description ? (
                    <p className="mt-3 text-lg leading-relaxed text-slate-600">{page.data.description}</p>
                  ) : null}
                  <div className="mt-6 flex flex-wrap items-center gap-3 border-b border-slate-200 pb-6">
                    <CopyMarkdownButton page={page} zh={zh} />
                  </div>
                  <div className="mt-6">
                    <Body components={components} />
                  </div>

                  {/* Prev / Next navigation */}
                  {prevPage || nextPage ? (
                    <div className="mt-12 grid gap-4 border-t border-slate-200 pt-8 sm:grid-cols-2">
                      {prevPage ? (
                        <a
                          href={prevPage.url}
                          className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 transition hover:border-blue-500/60 hover:bg-white"
                        >
                          <p className="text-xs font-medium text-slate-500">{zh ? "上一篇" : "Previous"}</p>
                          <p className="mt-1 text-base font-semibold text-slate-950">{prevPage.name}</p>
                        </a>
                      ) : (
                        <div />
                      )}
                      {nextPage ? (
                        <a
                          href={nextPage.url}
                          className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 text-right transition hover:border-blue-500/60 hover:bg-white"
                        >
                          <p className="text-xs font-medium text-slate-500">{zh ? "下一篇" : "Next"}</p>
                          <p className="mt-1 text-base font-semibold text-slate-950">{nextPage.name}</p>
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              ) : (
                <div className="rounded-3xl border border-slate-200 bg-white p-10">
                  <h1 className="text-2xl font-bold text-slate-950">
                    {zh ? "找不到这一页文档。" : "This documentation page does not exist."}
                  </h1>
                  <a href={`/${locale}/docs`} className="mt-4 inline-block font-semibold text-blue-700 underline underline-offset-4">
                    {zh ? "返回文档首页" : "Back to docs overview"}
                  </a>
                </div>
              )}
            </div>
          </main>

          <aside className="hidden px-5 py-12 xl:block">
            {page ? <OnThisPage page={page} zh={zh} /> : null}
          </aside>
        </div>

        <footer className="border-t border-slate-200/80 bg-white/75 py-8">
          <div className="mx-auto flex max-w-[1440px] items-center justify-between px-6 text-sm text-slate-600">
            <div className="flex items-center gap-4">
              <span className="font-semibold text-slate-950">BinaryTape</span>
              <span>Apache License 2.0</span>
            </div>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="font-medium text-slate-700 hover:text-slate-950">
              GitHub
            </a>
          </div>
        </footer>
      </div>
    </DocsLangProvider>
  );
}
