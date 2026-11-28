import { useCallback, useState } from "react";
import type { LibraryTab } from "../../PlaygroundLibrary";
import type { HistoryKind } from "./localHistory";

/** Keep the page's library choice even when its history is empty or still loading. */
export function useLibraryTab(kind: HistoryKind) {
  const key = `littlepress.playground.library-tab.v1.${kind}`;
  const [libraryTab, updateTab] = useState<LibraryTab>(() => {
    try {
      const value = window.localStorage.getItem(key);
      return value === "history" ? value : "presets";
    } catch { return "presets"; }
  });
  const setLibraryTab = useCallback((tab: LibraryTab) => {
    updateTab(tab);
    try { window.localStorage.setItem(key, tab); } catch { /* The choice still works in memory. */ }
  }, [key]);
  return { libraryTab, setLibraryTab };
}
