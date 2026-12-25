import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import { Menu, Settings, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { surfaceHref, surfaces, type SurfaceId } from "./surfaces";
import { useInterfaceLanguage } from "./useInterfaceLanguage";
import { websiteHome, websiteUrl } from "./website";
import { WorkspaceSettings, WorkspaceSettingsButton, type SettingsSection } from "./WorkspaceSettings";
import { ApiKeyPrompt } from "./ApiKeyPrompt";
import { useUiText } from "./useInterfaceLanguage";
import { NARROW_QUERY, useMediaQuery } from "./useMediaQuery";

/*
 * The workspace shell's chrome, the same on every workspace page (Playground and Atlas):
 *
 * - Wide window: a narrow rail along the left edge with an icon for each surface (Playground,
 *   Atlas, Docs) at the top and the user center link (when signed in) and Settings at the foot; each icon names
 *   itself in a tooltip. The page's own rail sits beside it with the logo at its top. A page
 *   draws that rail with `WorkspaceRail`, which keeps the logo's space free. The shell moves the
 *   page right by the narrow rail's width, `--workspace-left` in styles/tailwind.css; a page that
 *   fixes something to the left edge offsets it by the same variable.
 * - Narrow window (≤ 900 px): one bar across the top with the logo, the surface icons and a menu
 *   button. The menu opens below the bar with the page's rail, and the language and Settings at
 *   its foot. The shell moves the page below the bar, keeps it in place and inert while the menu
 *   is open, and gives it `h-workspace` / `min-h-workspace` for the height left under the bar.
 *   The bar's height is `--workspace-top` in styles/tailwind.css.
 *
 * Pages give their rail content and their own actions; the shell decides where the logo, the
 * surfaces, the menu, the language and Settings go, without reading anything inside a page.
 *
 * On paper the shell and the rail are gone, and the page starts at the edge of the sheet.
 */
type WorkspaceChrome = {
  current: SurfaceId | null;
  narrow: boolean;
  menuOpen: boolean;
  setMenuOpen: (open: boolean) => void;
  /** The menu button; focus comes back to it when the menu, or a dialog opened from it, closes. */
  menuButtonRef: RefObject<HTMLButtonElement | null>;
  /** Ties the bar's menu button to the page's menu as its trigger (Base UI detached trigger). */
  menuHandle: SheetPrimitive.Handle<unknown>;
  /** Where the page's menu is declared: right after the bar, outside the page that turns inert. */
  menuSlot: HTMLDivElement | null;
  /** Closes the menu and opens the Settings dialog, at `section` (General by default). */
  openSettings: (section?: SettingsSection) => void;
};

const WorkspaceChromeContext = createContext<WorkspaceChrome | null>(null);

export function useWorkspaceChrome(): WorkspaceChrome {
  const chrome = useContext(WorkspaceChromeContext);
  if (!chrome) throw new Error("useWorkspaceChrome needs the WorkspaceShell");
  return chrome;
}

export function WorkspaceHomeLink({ className }: { className?: string }) {
  const t = useUiText();
  const language = useInterfaceLanguage();
  // The logo leads back to the website's home page, in the interface language (decided 2026-10-21).
  return (
    <a className={cn("flex min-h-[33px] w-fit min-w-[132px] items-center text-foreground", className)} href={websiteHome(websiteUrl, language)} aria-label={t("LittlePress home", "LittlePress 首页")}>
      <span
        className="block aspect-[1060/260] w-[116px] bg-current mask-contain mask-no-repeat"
        aria-hidden="true"
        style={{ maskImage: `url("${import.meta.env.BASE_URL}brand/logo-lockup.svg")` }}
      />
    </a>
  );
}

const railItem = "grid size-10 flex-none cursor-pointer place-items-center rounded-[10px] text-ink-muted transition-colors hover:bg-muted hover:text-ink aria-[current=page]:bg-border aria-[current=page]:text-ink narrow:size-11";

/** The surfaces as icons: a column on the wide window's rail, a row in the narrow window's bar. */
function SurfaceLinks({ current, side }: { current: SurfaceId | null; side: "right" | "bottom" }) {
  const t = useUiText();
  return surfaces.map((surface) => {
    const Icon = surface.icon;
    const title = t(surface.title[0], surface.title[1]);
    return (
      <Tooltip key={surface.id}>
        <TooltipTrigger
          render={<a href={surfaceHref(surface.id)} />}
          className={railItem}
          aria-label={title}
          aria-current={surface.id === current ? "page" : undefined}
          // The current surface's icon marks where you are: a click stays on this page rather than
          // opening the surface's first page. A click that opens a new tab still does.
          onClick={surface.id === current ? (event) => { if (!(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) event.preventDefault(); } : undefined}
        >
          <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent side={side}>{title}</TooltipContent>
      </Tooltip>
    );
  });
}

/** The chrome around a workspace page (`current`, at `path`), and the Settings dialog. */
export function WorkspaceShell({ current, path, children }: { current: SurfaceId | null; path: string; children: ReactNode }) {
  const t = useUiText();
  const narrow = useMediaQuery(NARROW_QUERY);
  // The menu belongs to the page it was opened on, so a new page starts with it closed from its
  // first render: a menu that mounts open and closes on the next render can be left behind,
  // invisible, over the new page (Base UI does not finish its exit there).
  const [openOn, setOpenOn] = useState<string | null>(null);
  const menuOpen = narrow && openOn === path;
  const setMenuOpen = useCallback((open: boolean) => setOpenOn(open ? path : null), [path]);
  useEffect(() => { if (!narrow) setOpenOn(null); }, [narrow]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  // The button is the menu's trigger even though the menu is drawn by the page, so Tab from the
  // button goes into the open menu and the button names the menu it controls.
  const [menuHandle] = useState(() => SheetPrimitive.createHandle());
  // The menu is declared here rather than inside the page, which is inert while the menu is open:
  // Base UI keeps the menu's place in the Tab order with guards where it is declared.
  const [menuSlot, setMenuSlot] = useState<HTMLDivElement | null>(null);
  // The page behind the open menu keeps its place and does not scroll. Base UI's own scroll lock
  // (Settings, dialogs) waits until this one is released.
  useEffect(() => {
    if (!menuOpen) return;
    const root = document.documentElement;
    const previous = root.style.overflow;
    root.style.overflow = "hidden";
    return () => { root.style.overflow = previous; };
  }, [menuOpen]);
  const openSettings = useCallback((section: SettingsSection = "general") => {
    setOpenOn(null);
    setSettingsSection(section);
    setSettingsOpen(true);
  }, []);
  const chrome = useMemo(() => ({ current, narrow, menuOpen, setMenuOpen, menuButtonRef, menuHandle, menuSlot, openSettings }), [current, narrow, menuOpen, setMenuOpen, menuHandle, menuSlot, openSettings]);
  const label = t("Workspace navigation", "工作区导航");
  const settingsLabel = t("Settings", "设置");
  return (
    <WorkspaceChromeContext.Provider value={chrome}>
      <TooltipProvider delay={300}>
      {/* A jump to a heading stops below the narrow window's bar. */}
      <div className="narrow:[html:has(&)]:scroll-pt-[calc(var(--workspace-top)+8px)]">
        {narrow ? (
          <nav className="workspace-host-identity fixed inset-x-0 top-0 z-80 flex h-(--workspace-top) items-center gap-2 border-b border-border bg-background px-2 print:hidden" aria-label={label}>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <WorkspaceHomeLink className="min-h-11 min-w-0" />
              <div className="flex flex-none items-center gap-0.5"><SurfaceLinks current={current} side="bottom" /></div>
            </div>
            <SheetTrigger
              handle={menuHandle}
              ref={menuButtonRef}
              render={<Button variant="ghost" size="icon" />}
              className="workspace-menu-button size-11 flex-none"
              aria-expanded={menuOpen}
              aria-label={menuOpen ? t("Collapse navigation", "收起导航") : t("Expand navigation", "展开导航")}
            >
              {menuOpen ? <X aria-hidden="true" className="size-5" /> : <Menu aria-hidden="true" className="size-5" />}
            </SheetTrigger>
          </nav>
        ) : (
          <>
            <nav className="fixed inset-y-0 left-0 z-80 flex w-(--workspace-left) flex-col items-center gap-2.5 border-r border-border bg-page py-5 print:hidden" aria-label={label}>
              <SurfaceLinks current={current} side="right" />
              <div className="mt-auto flex flex-col items-center gap-2.5">
                <Tooltip>
                  <TooltipTrigger
                    render={<button type="button" ref={settingsButtonRef} className={cn("workspace-settings-trigger", railItem)} aria-label={settingsLabel} aria-haspopup="dialog" onClick={() => openSettings()} />}
                  >
                    <Settings size={19} strokeWidth={1.75} aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent side="right">{settingsLabel}</TooltipContent>
                </Tooltip>
              </div>
            </nav>
            {/* The logo at the top of the page's own rail. */}
            {current !== null && <div className="workspace-host-identity fixed top-0 left-(--workspace-left) z-80 h-14 w-[260px] border-r border-border bg-rail print:hidden">
              <WorkspaceHomeLink className="mx-3.5 mt-3" />
            </div>}
          </>
        )}
        {narrow ? <div ref={setMenuSlot} /> : null}
        <WorkspaceSettings open={settingsOpen} onOpenChange={setSettingsOpen} returnFocus={narrow ? menuButtonRef : settingsButtonRef} section={settingsSection} onSectionChange={setSettingsSection} />
        {/* Only the Playground generates with a model; Atlas and Docs never ask for a key. */}
        {current === "playground" ? <ApiKeyPrompt suppressed={settingsOpen} onAddKey={() => openSettings("keys")} /> : null}
        {/* The open menu covers the page; keep keyboard and screen reader focus out of it too. */}
        <div className="pt-(--workspace-top) pl-(--workspace-left)" inert={menuOpen ? true : undefined}>{children}</div>
      </div>
      </TooltipProvider>
    </WorkspaceChromeContext.Provider>
  );
}

/**
 * A page's left rail. Wide: a column beside the shell's narrow rail (the page places it with
 * `className`, writing wide-only layout with `wide:`) that leaves room for the logo above.
 * Narrow: the menu under the top bar (shadcn/ui Sheet on Base UI), with Settings (where the
 * interface language is chosen) at its foot. The menu is not modal, so the bar's button closes it again; Escape closes it too,
 * and focus goes back to the menu button unless closing moved it somewhere on purpose.
 * `initialFocus` picks the element focused when it opens. Where a rail scrolls, its scrollbar is the
 * thin bar the tool's other panels use, with no track.
 */
export function WorkspaceRail({ label, menuLabel, className, railRef, initialFocus, children }: {
  /** The rail's name. */
  label: string;
  /** The open menu's name on a narrow window; the rail's name by default. */
  menuLabel?: string;
  className?: string;
  railRef?: RefObject<HTMLElement | null>;
  initialFocus?: () => HTMLElement | null;
  children: ReactNode;
}) {
  const chrome = useWorkspaceChrome();
  if (!chrome.narrow) {
    return <aside ref={railRef} className={cn("pt-14 pb-3 scrollbar-thin scrollbar-thumb-input print:hidden", className)} aria-label={label}>{children}</aside>;
  }
  if (!chrome.menuSlot) return null;
  return createPortal(
    <Sheet handle={chrome.menuHandle} open={chrome.menuOpen} onOpenChange={chrome.setMenuOpen} modal={false} disablePointerDismissal>
      <SheetContent
        side="top"
        showOverlay={false}
        showCloseButton={false}
        initialFocus={initialFocus ? () => initialFocus() ?? true : true}
        finalFocus={() => {
          const active = document.activeElement;
          if (active && active !== document.body && !active.closest(".workspace-menu")) return false;
          return chrome.menuButtonRef.current ?? true;
        }}
        aria-label={menuLabel ?? label}
        className="workspace-menu z-70 gap-0 bg-rail p-0 shadow-none data-[side=top]:top-(--workspace-top) data-[side=top]:bottom-0 data-[side=top]:border-b-0"
      >
        <aside ref={railRef} className={cn(className, "min-h-0 flex-1 overflow-y-auto overscroll-contain border-r-0 scrollbar-thin scrollbar-thumb-input")} aria-label={label}>
          {children}
        </aside>
        <div className="flex-none border-t border-border p-2">
          <WorkspaceSettingsButton onClick={() => chrome.openSettings()} />
        </div>
      </SheetContent>
    </Sheet>,
    chrome.menuSlot,
  );
}
