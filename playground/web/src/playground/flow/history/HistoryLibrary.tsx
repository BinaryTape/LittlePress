import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SearchField } from "../../../shared/SearchField";
import { useUiText } from "../../../shared/useInterfaceLanguage";
import { HistoryEntry, LibraryEmpty } from "../../PlaygroundLibrary";
import type { HistoryNotice, RunHistory } from "./useRunHistory";
import { HistoryRow } from "./HistoryRow";

export function HistoryFeedback({ notice, retry }: { notice: HistoryNotice; retry: () => void }) {
  const t = useUiText();
  if (!notice) return null;
  const messages = {
    read_failed: t("History could not be read. Results generated now remain on this page.", "无法读取历史。现在生成的结果仍可在本页查看。"),
    open_failed: t("This record could not be opened. Select it again to retry.", "无法打开这条记录。请再次点击它重试。"),
    not_found: t("This record no longer exists, so it has been removed from the list.", "这条记录已经不存在，已从列表中移除。"),
    save_failed: t("This result could not be saved to history. It stays on this page.", "这次的结果没能存进历史，本页仍可查看。"),
    delete_failed: t("History could not be deleted. Try deleting it again.", "未能删除历史，请重试删除。"),
    invalid: t("This saved result cannot be opened. You can delete it; other history is still available.", "这条保存的结果无法打开。可以删除它，其他历史仍可使用。"),
  };
  return <div className="history-feedback mx-3 my-2 text-sm text-warning" role="status">
    <p>{messages[notice]}</p>
    {notice === "read_failed" && <Button variant="ghost" size="sm" onClick={retry}>{t("Read history again", "重新读取历史")}</Button>}
  </div>;
}

/** The History tab: this page's runs saved in this browser, searched and paged locally. */
export function HistoryLibrary<T>({ history, selected, open, remove }: {
  history: RunHistory<T>; selected: string | null;
  open: (id: string) => void; remove: (id?: string) => void;
}) {
  const t = useUiText();
  const [revealed, setRevealed] = useState<string | null>(null);
  useEffect(() => {
    if (!revealed) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || event.target.closest("[data-history-id]")?.getAttribute("data-history-id") !== revealed) setRevealed(null);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [revealed]);
  const { items, ready, query } = history;
  if (history.unavailable) {
    return <div className="chat-history-list min-h-0 flex-1 overflow-auto px-2 pb-4" aria-label={t("Generation history", "生成历史")}>
      <LibraryEmpty text={t("This browser does not allow the page to save history.", "这个浏览器不允许本页保存历史。")} />
    </div>;
  }
  return <>
    {items.length > 0 && <div className="px-4 pb-2">
      <Button variant="ghost" size="sm" onClick={() => {
        // Clearing deletes every record of this page's kind, whatever the search shows.
        const message = query.trim()
          ? t("Clear all history on this page? This deletes every record on this page, not only the ones matching your search. They will be deleted from this browser and cannot be restored.",
            "清空本页的全部历史？会删除本页的所有记录，不只是搜索出来的这些。记录会从这个浏览器删除，无法恢复。")
          : t("Clear all history on this page? The records will be deleted from this browser and cannot be restored.", "清空本页的全部历史？记录会从这个浏览器删除，无法恢复。");
        if (window.confirm(message)) remove();
      }}>{t("Clear history", "清空历史")}</Button>
    </div>}
    <div className="chat-history-list min-h-0 flex-1 overflow-auto px-2 pb-4 scrollbar-thin scrollbar-thumb-input" aria-label={t("Generation history", "生成历史")}>
      {!ready ? <LibraryEmpty text={t("Reading history…", "正在读取历史…")} />
        : items.length ? <>
          {items.map((item) => <HistoryRow key={item.id} id={item.id} revealed={revealed === item.id}
            onReveal={(value) => setRevealed(value ? item.id : null)} deleteLabel={t(`Delete ${item.title}`, `删除 ${item.title}`)} onDelete={() => remove(item.id)}>
            {item.broken ? <p className="px-3 py-2 text-sm text-muted-foreground">{item.title}<span className="block text-xs">{t("Cannot open this saved result", "无法打开此保存结果")}</span></p>
              : <HistoryEntry title={item.title} wrap pressed={item.id === selected} onSelect={() => open(item.id)}
                detail={new Date(item.createdAt).toLocaleString()} />}
          </HistoryRow>)}
          {history.hasMore && <div className="px-1 pt-2">
            <Button variant="ghost" size="sm" className="w-full" disabled={history.loadingMore} onClick={() => { void history.loadMore(); }}>
              {history.loadingMore ? t("Loading…", "正在读取…") : t("Load more", "加载更多")}
            </Button>
          </div>}
        </> : <LibraryEmpty text={history.readFailed ? t("History could not be read", "无法读取历史")
          : query.trim() ? t("No matching history", "没有匹配的历史记录") : t("No generation history yet", "还没有生成记录")} />}
    </div>
    <div className="flex-none border-t border-border px-2.5 py-3"><SearchField value={query} onChange={(event) => history.setQuery(event.target.value)} placeholder={t("Search history", "搜索历史")} aria-label={t("Search history", "搜索历史")} /></div>
  </>;
}
