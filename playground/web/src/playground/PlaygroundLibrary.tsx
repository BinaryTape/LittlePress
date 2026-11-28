import { ChevronLeft, ChevronRight, Clock3, GalleryVerticalEnd, History, Plus } from "lucide-react";
import { useEffect } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { SearchField } from "../shared/SearchField";
import { SegmentedControl } from "../shared/SegmentedControl";
import { useUiText } from "../shared/useInterfaceLanguage";
import { HistoryHelp } from "./flow/history/HistoryHelp";

/**
 * The library rail content shared by the Chat Widget and Report pages: a "New …" button, a
 * Presets / History switch (the segmented control Atlas uses for its grouping), preset and
 * history entries, a search field above the presets that says how many presets there are,
 * and the "‹ preset ›" switcher above the result. Each page owns its own state; these
 * components only draw it, so both pages look and behave the same. The rail itself is the
 * workspace shell's `WorkspaceRail` (a column, or the menu on a narrow window).
 */

export type LibraryTab = "presets" | "history";

export function LibraryRailHead({ newLabel, onNew, tab, onTabChange }: {
  newLabel: string;
  onNew: () => void;
  tab: LibraryTab;
  onTabChange: (tab: LibraryTab) => void;
}) {
  const t = useUiText();
  return (
    <div className="grid content-start gap-0.5 px-2 pt-2 pb-3">
      <Button variant="ghost" className={cn(railItem, "gap-2 font-medium")} onClick={onNew}>
        <Plus size={16} aria-hidden="true" />
        <span>{newLabel}</span>
      </Button>
      {/* ← and → move between the two, Space or Enter chooses; Tab leaves the switch. */}
      <div className="mt-1 flex min-w-0 items-center gap-1">
        <SegmentedControl
          look="wrap"
          label={t("Playground library", "Playground 资源库")}
          value={tab}
          onChange={onTabChange}
          segments={[
            { value: "presets", label: t("Presets", "预设"), icon: <GalleryVerticalEnd size={14} aria-hidden="true" /> },
            { value: "history", label: t("History", "历史"), icon: <History size={14} aria-hidden="true" /> },
          ]}
        />
        {tab === "history" && <HistoryHelp />}
      </div>
    </div>
  );
}

/** A preset or history entry in the rail: a full-width ghost button that wraps or truncates its title. */
const railItem = "h-auto min-h-10 w-full justify-start rounded-lg px-3 py-2 text-left font-normal text-ink-soft narrow:min-h-11";

/**
 * The preset search stays above the independently scrolling list. Its
 * placeholder says how many presets there are; its name stays "Search presets".
 */
export function LibrarySearch({ total, value, onChange }: { total: number; value: string; onChange: (value: string) => void }) {
  const t = useUiText();
  return (
    <div className="flex-none px-2.5 pb-3">
      <SearchField
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t(`Search ${total} presets`, `搜索 ${total} 个预设`)}
        aria-label={t("Search presets", "搜索预设")}
      />
    </div>
  );
}

/** `wrap`: long titles (reports) wrap onto more lines instead of being cut off. */
export function PresetEntry({ title, active, onSelect, lang, wrap }: { title: string; active: boolean; onSelect: () => void; lang?: string; wrap?: boolean }) {
  return (
    <Button
      variant="ghost"
      className={cn("chat-scenario", railItem, "wide:min-h-[34px] wide:py-1.5 aria-pressed:bg-muted aria-pressed:font-medium aria-pressed:text-foreground")}
      onClick={onSelect}
      aria-pressed={active}
      lang={lang}
    >
      <span className={wrap ? "min-w-0 whitespace-normal [overflow-wrap:anywhere]" : "min-w-0 truncate"}>{title}</span>
    </Button>
  );
}

/** One saved run. `pressed` is set when the page shows which run is open. */
export function HistoryEntry({ title, detail, onSelect, pressed, wrap }: { title: string; detail: string; onSelect: () => void; pressed?: boolean; wrap?: boolean }) {
  const line = wrap ? "whitespace-normal [overflow-wrap:anywhere]" : "truncate";
  return (
    <Button variant="ghost" className={cn("chat-history-entry", railItem, "aria-pressed:bg-muted aria-pressed:text-foreground")} onClick={onSelect} aria-pressed={pressed}>
      <span className="grid min-w-0 gap-px">
        <strong className={cn("font-normal", line)}>{title}</strong>
        <small className={cn("text-xs text-muted-foreground", line)}>{detail}</small>
      </span>
    </Button>
  );
}

export function LibraryEmpty({ text }: { text: string }) {
  return (
    <div className="grid justify-items-center gap-2 px-4 py-12 text-center text-xs text-muted-foreground">
      <Clock3 size={18} aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

/** "‹ title ›" above the result: steps through the presets in list order. The page places it (`className`). */
export function PresetSwitcher({ title, canPrevious, canNext, onStep, lang, className }: {
  title: string;
  canPrevious: boolean;
  canNext: boolean;
  onStep: (direction: -1 | 1) => void;
  lang?: string;
  className?: string;
}) {
  const t = useUiText();
  const step = "size-11 flex-none rounded-full";
  return (
    <nav className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)} aria-label={t("Preset navigation", "预设切换")}>
      <Button variant="ghost" size="icon" className={step} disabled={!canPrevious}
        onClick={() => onStep(-1)} aria-label={t("Previous preset", "上一个预设")}
        aria-keyshortcuts="ArrowLeft" title={t("Previous preset (←)", "上一个预设（←）")}><ChevronLeft className="size-5" aria-hidden="true" /></Button>
      <span className="min-w-0 truncate" title={title} aria-live="polite" lang={lang}>{title}</span>
      <Button variant="ghost" size="icon" className={step} disabled={!canNext}
        onClick={() => onStep(1)} aria-label={t("Next preset", "下一个预设")}
        aria-keyshortcuts="ArrowRight" title={t("Next preset (→)", "下一个预设（→）")}><ChevronRight className="size-5" aria-hidden="true" /></Button>
    </nav>
  );
}

/**
 * ← and → step through the presets from anywhere on the page, except while the reader is
 * typing, using a control that needs the arrow keys, inside the rendered result, inside
 * one of the page's own panels (`ignoreWithin`), or while a dialog or menu is open. The
 * rendered result sits in a shadow root, so a key pressed inside it reaches the page with
 * the preview's host element as its target.
 */
export function usePresetArrowKeys(enabled: boolean, step: (direction: -1 | 1) => void, ignoreWithin: string) {
  useEffect(() => {
    if (!enabled) return;
    const onPresetArrow = (event: KeyboardEvent) => {
      if ((event.key !== "ArrowLeft" && event.key !== "ArrowRight") || event.defaultPrevented
        || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest(
        `input, textarea, select, [contenteditable], [role="slider"], [role="spinbutton"], [role="tablist"], [role="radiogroup"], [role="listbox"], .lp-preview-host, ${ignoreWithin}`,
      ))) return;
      // A popup that is closing (Base UI marks it `data-closed` while it fades out) no longer counts.
      if ([...document.querySelectorAll('dialog[open], [role="dialog"]:not([data-closed]), [role="menu"]:not([data-closed])')]
        .some((element) => element.getClientRects().length > 0)) return;
      event.preventDefault();
      step(event.key === "ArrowLeft" ? -1 : 1);
    };
    document.addEventListener("keydown", onPresetArrow);
    return () => document.removeEventListener("keydown", onPresetArrow);
  }, [enabled, step, ignoreWithin]);
}
