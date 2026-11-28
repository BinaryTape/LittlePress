import type { Node, Root } from "fumadocs-core/page-tree";
import { useMemo, useState } from "react";
import { cn } from "cn";
import { SearchField } from "../shared/SearchField";
import { useUiText } from "../shared/useInterfaceLanguage";
import { useWorkspaceChrome } from "../shared/WorkspaceChrome";
import { docsSource, type DocsPage } from "./source";

/*
 * The docs' rail searches every page and lists the guides in the order set by meta.json.
 * Picking a page or a result closes the narrow window's menu, also when it stays on this page.
 * Search reads the text Fumadocs keeps for it (structuredData), so code blocks are not searched.
 */

type Hit = { href: string; title: string; heading?: string; passage?: string };

/** Search text as a reader sees it: without Markdown's escapes, bold marks and code marks. */
function plain(text: string): string {
  return text.replace(/\\(.)/g, "$1").replace(/\*\*|`/g, "");
}

/** A stretch of `text` around the first place `word` appears in it. */
function around(text: string, word: string): string {
  const start = Math.max(0, text.toLowerCase().indexOf(word) - 24);
  const end = Math.min(text.length, start + 120);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/**
 * Where every word typed appears: page titles and descriptions first, then section headings, then
 * sections whose heading and text hold them between them (one result per section, showing the
 * first passage with one of the words).
 */
function search(pages: DocsPage[], query: string): Hit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const has = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  const titles: Hit[] = [];
  const headings: Hit[] = [];
  const passages: Hit[] = [];
  for (const page of pages) {
    const title = page.data.title;
    const { headings: pageHeadings, contents } = page.data.structuredData;
    const titleFound = has(`${title} ${page.data.description ?? ""}`);
    if (titleFound) titles.push({ href: page.url, title });
    // The text of each section, by heading id; "" is the page's opening text.
    const texts = new Map<string, string[]>();
    for (const content of contents) {
      const section = content.heading ?? "";
      texts.set(section, [...(texts.get(section) ?? []), plain(content.content)]);
    }
    for (const section of ["", ...pageHeadings.map((heading) => heading.id)]) {
      const name = section ? plain(pageHeadings.find((heading) => heading.id === section)?.content ?? "") : undefined;
      const href = section ? `${page.url}#${section}` : page.url;
      if (name && has(name)) {
        headings.push({ href, title, heading: name });
        continue;
      }
      if (!section && titleFound) continue;
      const body = texts.get(section) ?? [];
      if (!has(`${name ?? ""} ${body.join(" ")}`)) continue;
      const word = words.find((each) => body.some((text) => text.toLowerCase().includes(each)));
      const text = word ? body.find((each) => each.toLowerCase().includes(word)) : undefined;
      passages.push({ href, title, heading: name, passage: text && word ? around(text, word) : undefined });
    }
  }
  return [...titles, ...headings, ...passages].slice(0, 12);
}

function Pages({ nodes, current, lang, onPick }: { nodes: Node[]; current: string; lang: string; onPick: () => void }) {
  return nodes.map((node, i) => {
    if (node.type === "separator") {
      return <p key={`separator-${i}`} lang={lang} className="px-3 pt-5 pb-1.5 text-xs font-medium text-ink-muted">{node.name}</p>;
    }
    if (node.type === "folder") {
      return (
        <div key={`folder-${i}`}>
          <p lang={lang} className="px-3 pt-5 pb-1.5 text-xs font-medium text-ink-muted">{node.name}</p>
          <Pages nodes={node.children} current={current} lang={lang} onPick={onPick} />
        </div>
      );
    }
    const selected = node.url === current;
    return (
      <a
        key={node.url}
        href={node.url}
        lang={lang}
        onClick={(event) => {
          onPick();
          if (!selected || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          // The page being read: back to its top, without a second entry in the history.
          event.preventDefault();
          if (window.location.hash) window.history.replaceState(window.history.state, "", node.url);
          window.scrollTo(0, 0);
        }}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "flex min-h-9 items-center rounded-lg px-3 text-sm transition-colors narrow:min-h-11",
          selected ? "bg-muted font-medium text-ink" : "text-ink-soft hover:bg-muted hover:text-ink",
        )}
      >
        {node.name}
      </a>
    );
  });
}

export function DocsNavigation({ tree, lang, current }: { tree: Root; lang: string; current: string }) {
  const t = useUiText();
  const { setMenuOpen } = useWorkspaceChrome();
  const [query, setQuery] = useState("");
  const pages = useMemo(() => docsSource.getPages(lang), [lang]);
  const hits = useMemo(() => search(pages, query), [pages, query]);
  return (
    <nav className="grid content-start gap-1 px-2 pt-2 pb-4" aria-label={t("Docs pages", "文档目录")}>
      <div className="px-1 pb-1">
        <SearchField
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Search the docs", "搜索文档")}
          aria-label={t("Search the docs", "搜索文档")}
        />
      </div>
      {query.trim() ? (
        hits.length ? (
          <ul className="grid gap-0.5" aria-label={t("Search results", "搜索结果")}>
            {hits.map((hit) => (
              <li key={hit.href}>
                <a
                  href={hit.href}
                  lang={lang}
                  onClick={() => {
                    setQuery("");
                    setMenuOpen(false);
                  }}
                  className="grid min-h-9 content-center rounded-lg px-3 py-1.5 text-sm text-ink-soft hover:bg-muted hover:text-ink narrow:min-h-11"
                >
                  <span className="truncate font-medium text-ink">{hit.heading ?? hit.title}</span>
                  {hit.passage ? <span className="line-clamp-2 text-xs text-ink-muted">{hit.passage}</span>
                    : hit.heading ? <span className="truncate text-xs text-ink-muted">{hit.title}</span> : null}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-3 py-2 text-sm text-ink-muted">{t("Nothing found.", "没有找到。")}</p>
        )
      ) : (
        <Pages nodes={tree.children} current={current} lang={lang} onPick={() => setMenuOpen(false)} />
      )}
    </nav>
  );
}
