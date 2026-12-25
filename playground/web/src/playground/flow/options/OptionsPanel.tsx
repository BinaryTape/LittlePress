import { Settings2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useMediaQuery } from "../../../shared/useMediaQuery";
import { useUiText } from "../../../shared/useInterfaceLanguage";
import { composerIcon } from "../../Composer";

/**
 * The Options panel of the Report and Chat Widget pages: one panel on the right with a
 * title, line tabs and a close button. It starts closed. On a wide window (more than
 * 1200 px) it is a 344 px column next to the main area; at 1200 px and below it is a modal
 * bottom sheet. Options opens from its composer button or a blocking note; closing returns
 * focus to that opener, or the composer if the note is gone. The Run tab opens with the Run settings (`RunSettings.tsx`):
 * when the model list has a problem, why and a retry. The model itself
 * is chosen in the composer row.
 */
export type OptionsPanelState = ReturnType<typeof useOptionsPanel>;

const panelId = "options-panel";
// Keep room for the result beside both the library rail and the 344 px Options column.
// Navigation keeps its own 900 px breakpoint.
const OPTIONS_INLINE_QUERY = "(min-width: 1201px)";

function selectedTab(panel: HTMLElement | null) {
  return panel?.querySelector<HTMLElement>("[role='tab'][aria-selected='true']") ?? null;
}

export function useOptionsPanel() {
  const narrow = !useMediaQuery(OPTIONS_INLINE_QUERY);
  // The layout the panel was opened in. Switching between the column and the sheet closes
  // it, so a modal sheet never covers the page on its own after a resize.
  const [openIn, setOpenIn] = useState<"wide" | "narrow" | null>(null);
  const layout = narrow ? "narrow" : "wide";
  const open = openIn === layout;
  useEffect(() => {
    if (openIn !== null && openIn !== layout) setOpenIn(null);
  }, [openIn, layout]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const foldedTriggerRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const openPanel = useCallback(() => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpenIn(narrow ? "narrow" : "wide");
    // The column sits after the main area in reading order; take the reader to its tabs.
    // (The sheet's initialFocus does this on a narrow window.)
    if (!narrow) window.requestAnimationFrame(() => selectedTab(panelRef.current)?.focus({ preventScroll: true }));
  }, [narrow]);
  /** Return to the opener, including a blocking note when the Report composer is folded. */
  const close = useCallback((returnFocus = true) => {
    setOpenIn(null);
    if (returnFocus) window.requestAnimationFrame(() => {
      const opener = openerRef.current;
      const target = opener?.isConnected ? opener : triggerRef.current ?? foldedTriggerRef.current;
      target?.focus({ preventScroll: true });
    });
  }, []);
  const toggle = useCallback(() => (open ? close() : openPanel()), [open, close, openPanel]);

  return { narrow, open, openPanel, close, toggle, triggerRef, foldedTriggerRef, panelRef };
}

/**
 * The Options button at the start of a composer row: a round icon button named "Options", with
 * the name as a tooltip. `attention` adds a small dot while a setting in the panel keeps send
 * unavailable; `describedBy` points at the line above the composer that says why.
 */
export function OptionsTrigger({ options, attention = false, describedBy }: { options: OptionsPanelState; attention?: boolean; describedBy?: string }) {
  const t = useUiText();
  const label = t("Options", "选项");
  return (
    <Tooltip>
      <TooltipTrigger
        render={(
          <Button
            ref={options.triggerRef}
            variant="ghost"
            size="icon"
            className={cn("options-trigger relative", composerIcon)}
          />
        )}
        aria-label={label}
        aria-expanded={options.open}
        aria-controls={options.open ? panelId : undefined}
        aria-haspopup={options.narrow ? "dialog" : undefined}
        aria-describedby={attention ? describedBy : undefined}
        data-attention={attention ? "true" : undefined}
        onClick={options.toggle}
      >
        <Settings2 aria-hidden="true" className="size-[18px]" />
        {attention ? <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-error ring-2 ring-background" aria-hidden="true" /> : null}
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

export type OptionsTab<T extends string> = { value: T; label: string; content: ReactNode };

const panelLayout = "options-panel grid min-h-0 w-full min-w-0 grid-rows-[auto_minmax(0,1fr)] bg-rail [overflow-anchor:none]";

/**
 * The panel itself. `className` places the wide column in the page's grid; the page keeps
 * a grid track for it only while it is open.
 */
export function OptionsPanel<T extends string>({ options, container, tabs, tab, onTabChange, className }: {
  options: OptionsPanelState;
  /** The page's shell, so the sheet keeps the page's CSS context. */
  container: HTMLElement | null;
  tabs: readonly OptionsTab<T>[];
  tab: T;
  onTabChange: (tab: T) => void;
  className?: string;
}) {
  const t = useUiText();
  const label = t("Options", "选项");
  const body = (
    <>
      <div className="options-panel-head flex min-h-[52px] items-center justify-between gap-3 pt-2 pr-2.5 pl-4">
        <h2 className="text-sm leading-snug font-semibold">{label}</h2>
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full text-muted-foreground narrow:size-11"
          onClick={() => options.close()}
          aria-label={t("Close options", "关闭选项")}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <Tabs value={tab} onValueChange={(value) => onTabChange(value as T)} className="min-h-0 gap-0">
        <TabsList variant="line" activateOnFocus aria-label={t("Options view", "选项视图")} className="w-full flex-none px-2.5">
          {tabs.map((item) => <TabsTrigger key={item.value} value={item.value}>{item.label}</TabsTrigger>)}
        </TabsList>
        {tabs.map((item) => (
          <TabsContent
            key={item.value}
            value={item.value}
            className="options-panel-body grid min-h-0 grid-cols-[minmax(0,1fr)] content-start gap-[18px] overflow-y-auto overscroll-contain px-4 pt-[18px] pb-7 scrollbar-thin scrollbar-thumb-input"
          >
            {item.content}
          </TabsContent>
        ))}
      </Tabs>
    </>
  );

  if (options.narrow) {
    return (
      <Sheet open={options.open} onOpenChange={(open) => (open ? options.openPanel() : options.close())}>
        {/* A modal bottom sheet; Escape or a click on the page behind closes it. */}
        <SheetContent
          side="bottom"
          container={container}
          showCloseButton={false}
          aria-modal="true"
          aria-label={label}
          initialFocus={() => selectedTab(options.panelRef.current) ?? true}
          finalFocus={false}
          className="h-[min(80dvh,720px)] max-h-[calc(100dvh-24px)] gap-0 rounded-t-[20px] border border-b-0 border-border p-0 pb-[env(safe-area-inset-bottom)] data-[side=bottom]:h-[min(80dvh,720px)]"
        >
          <div ref={options.panelRef} id={panelId} className={cn(panelLayout, "h-full rounded-t-[20px]")}>
            {body}
          </div>
        </SheetContent>
      </Sheet>
    );
  }
  if (!options.open) return null;
  return (
    <aside ref={options.panelRef} id={panelId} className={cn(panelLayout, "border-l border-border print:hidden", className)} aria-label={label}>
      {body}
    </aside>
  );
}
