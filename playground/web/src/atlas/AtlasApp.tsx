import { browseTitle, canonicalBrowseHash, detailBrowseContext, filterDestinations, navigationLabel, normalizeFilterIds, resolveBrowseRoute } from "@littlepress/atlas-lab/browse-navigation";
import { translate, translateApiError, type Language } from "@littlepress/atlas-lab/locale";
import type { Bootstrap, ComponentRecord } from "@littlepress/atlas-lab/types";
import { ChevronDown, Info, Moon, Smartphone, Sun, Tablet, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "cn";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Toggle } from "@/components/ui/toggle";
import { SearchField } from "../shared/SearchField";
import { SegmentedControl } from "../shared/SegmentedControl";
import { useInterfaceLanguage } from "../shared/useInterfaceLanguage";
import { useWorkspaceChrome, WorkspaceRail } from "../shared/WorkspaceChrome";
import { AtlasBrowse, componentLabel, componentNote, visibleGroups } from "./AtlasBrowse";
import { AtlasDetail } from "./AtlasDetail";
import { PACKS, useAtlasPreferences, type AtlasPreferences, type PackKey, type PreviewMode } from "./atlasPreferences";
import { useAtlasPreviewSheets } from "./atlasPreviewStyles";
import { AtlasTokens, readPack } from "./AtlasTokens";
import { DEFAULT_HASH, isTokensHash, useAtlasData, type AtlasLoaded } from "./useAtlasData";

function useHash() {
  const [hash, setHash] = useState(() => window.location.hash || DEFAULT_HASH);
  useEffect(() => {
    const update = () => setHash(window.location.hash || DEFAULT_HASH);
    window.addEventListener("hashchange", update);
    window.addEventListener("popstate", update);
    return () => {
      window.removeEventListener("hashchange", update);
      window.removeEventListener("popstate", update);
    };
  }, []);
  return hash;
}

/** A new history entry for the page, like any link; hashchange then loads it. */
function goTo(hash: string) {
  if (hash !== (window.location.hash || DEFAULT_HASH)) window.location.hash = hash;
}

const label = "text-[13px] leading-normal font-[550] text-ink";

/** Each pack's page, sunken surface, text and accent colours, as the style switch shows them. */
const SWATCH_ROLES = ["--background", "--surface-variant", "--text", "--accent"] as const;

function usePackSwatches(sheets: readonly CSSStyleSheet[] | null, mode: PreviewMode) {
  return useMemo(() => {
    if (!sheets) return null;
    const values = readPack(sheets, PACKS.map((pack) => ({ pack: pack.key, mode })), SWATCH_ROLES);
    return new Map<PackKey, string[]>(PACKS.map((pack, index) => [pack.key, SWATCH_ROLES.map((role) => values[index][role])]));
  }, [sheets, mode]);
}

function Swatches({ colors }: { colors: readonly string[] | undefined }) {
  if (!colors) return null;
  return (
    <span className="ml-auto flex flex-none gap-[3px]" aria-hidden="true">
      {colors.map((color, index) => <i key={index} className="size-[13px] rounded-[4px] border border-foreground/10" style={{ background: color }} />)}
    </span>
  );
}

/**
 * The style switch (shadcn/ui Popover on Base UI). Folded, it shows the current style and its
 * colours in the preview's light or dark mode; opened, the five styles. A choice applies at once
 * and folds it again. The small button beside it opens the design tokens sheet.
 */
function StylePicker({ preferences, setPreference, language, sheets, onTokens, tokensButtonRef }: {
  preferences: AtlasPreferences;
  setPreference: ReturnType<typeof useAtlasPreferences>[1];
  language: Language;
  sheets: readonly CSSStyleSheet[] | null;
  onTokens: () => void;
  tokensButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  const t = (key: string) => translate(language, key);
  const [open, setOpen] = useState(false);
  const swatches = usePackSwatches(sheets, preferences.mode);
  const current = PACKS.find((pack) => pack.key === preferences.pack) ?? PACKS[0];
  return (
    <div className="flex items-center gap-2.5">
      <span className={label} id="atlas-style-label">{t("style")}</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          aria-labelledby="atlas-style-label atlas-style-current"
          className="flex min-h-9 w-[190px] items-center gap-2 rounded-md border border-border bg-background px-2 py-1.5 text-left text-xs font-medium text-ink-label hover:bg-surface-sunken narrow:min-h-11"
        >
          <span id="atlas-style-current">{current.label}</span>
          <Swatches colors={swatches?.get(current.key)} />
          <ChevronDown size={14} aria-hidden="true" className={cn("flex-none transition-transform", open && "rotate-180", !swatches && "ml-auto")} />
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={4} aria-label={t("style")} className="w-(--anchor-width) gap-0.5 p-1">
          {PACKS.map((pack) => (
            <button
              key={pack.key}
              type="button"
              aria-pressed={pack.key === preferences.pack}
              onClick={() => { setPreference("pack", pack.key); setOpen(false); }}
              className="flex min-h-[34px] w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink-label hover:bg-surface-sunken hover:text-ink aria-pressed:bg-surface-sunken aria-pressed:font-semibold aria-pressed:text-ink narrow:min-h-11"
            >
              <span>{pack.label}</span>
              <Swatches colors={swatches?.get(pack.key)} />
            </button>
          ))}
        </PopoverContent>
      </Popover>
      <Button
        ref={tokensButtonRef}
        variant="ghost"
        size="icon-sm"
        className="text-ink-muted narrow:size-11"
        aria-haspopup="dialog"
        aria-label={t("designTokens")}
        title={t("designTokens")}
        onClick={onTokens}
      >
        <Info aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
  );
}

/** "Available in": the filters at the top of the rail, above the components they leave. */
function AtlasFilters({ bootstrap, filterIds, language }: { bootstrap: Bootstrap | null; filterIds: string[]; language: Language }) {
  const t = (key: string) => translate(language, key);
  const destinations = filterDestinations(bootstrap?.navigation);
  const active = new Set(filterIds);
  const toggleFilter = (id: string, checked: boolean) => {
    const next = checked ? [...filterIds, id] : filterIds.filter((value) => value !== id);
    goTo(canonicalBrowseHash(normalizeFilterIds(next, bootstrap?.navigation)));
  };
  return (
    <div className="flex-none px-3 pt-2">
      {/* One checkbox per destination in navigation.json; nothing checked lists every component,
          several list what every checked destination can generate. */}
      <fieldset className="mt-2 grid min-w-0 gap-0.5 border-0 p-0">
        <legend className={cn(label, "px-1.5 pb-1.5")}>{t("availableIn")}</legend>
        {destinations.map((destination) => (
          <label key={destination.id} className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[13px] font-medium text-ink hover:bg-surface-sunken narrow:min-h-11">
            <Checkbox
              checked={active.has(destination.id)}
              onCheckedChange={(checked) => toggleFilter(destination.id, checked)}
              className="border-ink-muted"
            />
            <span>{navigationLabel(destination.label, language)}</span>
          </label>
        ))}
      </fieldset>
    </div>
  );
}

/**
 * The preview settings, one row above the list or the component page: style (and the design
 * tokens beside it), preview language, device, light or dark. On a wide window the row stays at
 * the top while the page scrolls. On a narrow one a summary opens the same controls on demand,
 * and the bar scrolls away with the page.
 */
function AtlasPreviewBar({ preferences, setPreference, language, sheets, onTokens, tokensButtonRef, tokensOpen }: {
  preferences: AtlasPreferences;
  setPreference: ReturnType<typeof useAtlasPreferences>[1];
  language: Language;
  sheets: readonly CSSStyleSheet[] | null;
  onTokens: () => void;
  tokensButtonRef: RefObject<HTMLButtonElement | null>;
  tokensOpen: boolean;
}) {
  const t = (key: string) => translate(language, key);
  const [expanded, setExpanded] = useState(tokensOpen);
  // A tokens deep link or a resize while its sheet is open must leave the return-focus button
  // visible. Keep the controls expanded after closing the sheet, including on a narrow window.
  useEffect(() => { if (tokensOpen) setExpanded(true); }, [tokensOpen]);
  const currentPack = PACKS.find((pack) => pack.key === preferences.pack) ?? PACKS[0];
  const summary = [currentPack.label, preferences.lang === "en" ? "EN" : "中文", t(preferences.device),
    preferences.mode === "dark" ? t("previewDark") : t("previewLight")].join(" · ");
  return (
    <div className="atlas-preview-bar border-b border-border bg-background wide:sticky wide:top-0 wide:z-40" role="group" aria-label={t("previewSettings")}>
      <div className="px-4 py-2 wide:hidden">
        <Button
          variant="ghost"
          className="h-auto min-h-11 w-full justify-between gap-2 px-0 py-1 text-left whitespace-normal"
          aria-label={t("previewSettings")}
          aria-describedby="atlas-preview-summary"
          aria-expanded={expanded}
          aria-controls="atlas-preview-controls"
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="min-w-0">
            <span className="block text-[13px]">{t("previewSettings")}</span>
            <span id="atlas-preview-summary" className="block text-xs font-normal text-ink-label [overflow-wrap:anywhere]">{summary}</span>
          </span>
          <ChevronDown aria-hidden="true" className={cn("size-4", expanded && "rotate-180")} />
        </Button>
      </div>
      {/* The controls start where the list and the component page do (their 1320 px column, at the
          headings' 16 px), while the bar's background and rule span the page. */}
      <div id="atlas-preview-controls" className={cn("mx-auto flex min-h-14 w-full max-w-[1320px] flex-wrap items-center gap-x-7 gap-y-2.5 px-4 py-2.5 narrow:flex-col narrow:items-start narrow:pt-0", !expanded && "narrow:hidden")}>
        <StylePicker preferences={preferences} setPreference={setPreference} language={language} sheets={sheets} onTokens={onTokens} tokensButtonRef={tokensButtonRef} />
        {/* Kept together, so the row breaks before them in both languages rather than inside. */}
        <div className="flex flex-wrap items-center gap-x-7 gap-y-2.5 phone:gap-x-3">
          <div className="flex items-center gap-2.5">
            {/* On a phone the two switches say what they are by themselves; their names stay for
                screen readers on the switches. */}
            <span className={cn(label, "phone:hidden")}>{t("previewLanguage")}</span>
            <SegmentedControl look="wrap" label={t("previewLanguage")} value={preferences.lang} onChange={(lang) => setPreference("lang", lang)}
              segments={[{ value: "en", label: "EN" }, { value: "zh", label: "中文" }]} />
          </div>
          <div className="flex items-center gap-2.5">
            <span className={cn(label, "phone:hidden")}>{t("device")}</span>
            <SegmentedControl look="wrap" label={t("device")} value={preferences.device} onChange={(device) => setPreference("device", device)}
              segments={[
                { value: "phone", label: t("phone"), title: "iPhone 17 Pro · 402×874", icon: <Smartphone size={14} aria-hidden="true" /> },
                { value: "tablet", label: t("tablet"), title: "iPad · 1210×834", icon: <Tablet size={14} aria-hidden="true" /> },
              ]} />
          </div>
          <Toggle
            pressed={preferences.mode === "dark"}
            onPressedChange={(pressed) => setPreference("mode", pressed ? "dark" : "light")}
            aria-label={t("toggleMode")}
            title={t("toggleMode")}
            variant="outline"
          >
            {preferences.mode === "dark" ? <Moon size={16} aria-hidden="true" /> : <Sun size={16} aria-hidden="true" />}
          </Toggle>
        </div>
      </div>
    </div>
  );
}

/** The rest of the rail: the components in the current grouping, with the search at the foot. */
function ItemNavigation({ loaded, filterIds, preferences, setPreference, language, query, setQuery, currentId }: {
  loaded: AtlasLoaded | null;
  filterIds: string[];
  preferences: AtlasPreferences;
  setPreference: ReturnType<typeof useAtlasPreferences>[1];
  language: Language;
  query: string;
  setQuery: (value: string) => void;
  currentId: string | null;
}) {
  const t = (key: string, values?: Record<string, unknown>) => translate(language, key, values);
  const title = t("components");
  const groups = loaded ? visibleGroups(loaded.bootstrap.components, loaded.bootstrap, filterIds, preferences.group, query, language) : [];
  const item = "flex min-h-9 w-full items-center rounded-md px-3 py-2 text-left text-xs leading-[1.6] text-ink-label [overflow-wrap:anywhere] hover:bg-surface-sunken hover:text-ink aria-[current=page]:bg-surface-sunken aria-[current=page]:text-ink narrow:min-h-11";
  // The heading and the grouping on top, the list scrolling under them, the search at the foot.
  return (
    <>
      <div className="flex-none px-3 pt-6 pb-3">
        <h2 className="mx-3 mb-4 text-[13px] font-semibold">{title}</h2>
        <SegmentedControl
          look="wrap"
          label={t("groupBy")}
          value={preferences.group}
          onChange={(group) => setPreference("group", group)}
          segments={[{ value: "type", label: t("groupByType") }, { value: "scenario", label: t("groupByScenario") }]}
        />
      </div>
      <div id="atlas-context-nav" className="min-h-0 flex-1 overflow-y-auto px-3 pt-2 pb-6 scrollbar-thin scrollbar-thumb-input">
        {groups.map((group) => (
          <div key={group.key} className="context-group">
            <h4 className="mx-3 mt-5 mb-1.5 text-[10px] font-semibold text-ink-label [.context-group:first-child_&]:mt-0">{navigationLabel(group.label, language)}</h4>
            {group.records.map((record) => {
              const note = componentNote(record, language);
              return (
                <a key={record.id} href={`#/c/${record.id}`} className={item} aria-current={record.id === currentId ? "page" : undefined}>
                  <span className="min-w-0">
                    {componentLabel(record, language)}
                    {note ? <span className="unused-note block text-[10.5px] leading-[1.5] text-ink-muted">{note}</span> : null}
                  </span>
                </a>
              );
            })}
          </div>
        ))}
        {groups.length ? null : <p className="p-3 text-xs text-ink-label">{t("noMatches")}</p>}
      </div>
      <div className="flex-none border-t border-border px-3 py-3">
        <SearchField
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t("searchItems")}
          placeholder={t("searchTitle", { name: title })}
        />
      </div>
    </>
  );
}

/**
 * The Atlas component catalogue in the Playground. Atlas owns the data, the read API
 * (`/atlas-lab/api/lab/*` through the Vite proxy) and the logic that sorts and describes it
 * (`@littlepress/atlas-lab`); this page draws it. Routes stay hash links so older addresses keep
 * working: `#/browse/<ids>/components`, `#/c/<id>`; `#/design-tokens` (or `#/tokens`) opens the
 * design tokens sheet over the page the reader was on; anything else lands on a component list.
 * Demos are drawn in shadow roots with Atlas's own stylesheets. One rail holds the filters and the
 * components; the preview settings are a row above the page. On a narrow window the rail is in the
 * workspace menu (shared/WorkspaceChrome.tsx).
 */
export function AtlasApp() {
  const language = useInterfaceLanguage();
  const t = (key: string, values?: Record<string, unknown>) => translate(language, key, values);
  const hash = useHash();
  // The page under the sheet: a tokens link keeps the page the reader was on, and opened
  // directly it is the list of all components.
  const [contentHash, setContentHash] = useState(() => (isTokensHash(hash) ? DEFAULT_HASH : hash));
  if (!isTokensHash(hash) && hash !== contentHash) setContentHash(hash);
  // The sheet opened from the button beside Style, which leaves the address as it is.
  const [tokensRequested, setTokensRequested] = useState(false);
  const { state, retry } = useAtlasData(contentHash);
  const [preferences, setPreference] = useAtlasPreferences();
  const [sheetsAttempt, setSheetsAttempt] = useState(0);
  const { sheets, error: sheetsError } = useAtlasPreviewSheets(sheetsAttempt);
  // Retry reads the data and, if they failed too, the demo styles.
  const retryAll = useCallback(() => {
    retry();
    if (sheetsError) setSheetsAttempt((value) => value + 1);
  }, [retry, sheetsError]);
  const chrome = useWorkspaceChrome();
  const { narrow, setMenuOpen } = chrome;
  const [query, setQuery] = useState("");
  const tokensButtonRef = useRef<HTMLButtonElement>(null);
  const viewRef = useRef<HTMLElement>(null);
  // The filters of the last list the reader opened, for the detail page's way back.
  const lastBrowse = useRef<{ filterIds: string[] } | null>(null);

  const loaded = state.status === "ready" ? state.loaded : "previous" in state ? state.previous : null;
  const page = state.status === "ready" ? state.loaded.page : null;
  // The preview settings, the rail's filters and components, and the design tokens sheet belong
  // to the catalogue: not shown to a reader it is not offered to, and not before the first answer
  // says whether it is (so they never flash up and vanish again).
  const catalogueShown = state.status !== "locked" && !(state.status === "loading" && !loaded);
  const tokensOpen = catalogueShown && (isTokensHash(hash) || tokensRequested);
  // The filters follow the address at once, even while the list for it is still loading, so a
  // second click right after the first starts from the new filters.
  const browsing = loaded ? resolveBrowseRoute(contentHash, loaded.bootstrap.navigation) : null;
  if (browsing) lastBrowse.current = { filterIds: browsing.filterIds };
  const filterIds = browsing ? browsing.filterIds : detailBrowseContext(lastBrowse.current, loaded?.bootstrap.navigation).filterIds;

  // A new page starts at the top and, on a narrow window, puts focus on its heading; a change of
  // interface language redraws the page on screen and keeps the reader where they were.
  const shownHash = page?.hash ?? null;
  const firstPage = useRef(true);
  useLayoutEffect(() => {
    if (!shownHash) return;
    if (firstPage.current) { firstPage.current = false; return; }
    window.scrollTo(0, 0);
    if (narrow) viewRef.current?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  }, [shownHash]);
  // Any new address closes the menu and a sheet opened from the button; only a new page clears
  // the search, so opening and closing the sheet through its link keeps it.
  useEffect(() => { setMenuOpen(false); setTokensRequested(false); }, [hash, setMenuOpen]);
  useEffect(() => { setQuery(""); }, [contentHash]);

  const openTokens = useCallback(() => {
    setMenuOpen(false);
    setTokensRequested(true);
  }, [setMenuOpen]);
  const closeTokens = useCallback(() => {
    setTokensRequested(false);
    // Closing a sheet opened by its link goes to the page underneath as a new history entry,
    // so Back opens the sheet again.
    if (isTokensHash(window.location.hash)) goTo(contentHash);
  }, [contentHash]);

  const centered = "async-state mx-auto grid min-h-[62dvh] place-content-center text-ink-label";
  const notice = (title: string, text: string, action: ReactNode, role?: "alert") => (
    <div className={cn(centered, "w-[min(100%,560px)] justify-items-start gap-2.5")} role={role}>
      <h1 tabIndex={-1} className="text-[28px] leading-[1.2] font-semibold text-ink outline-none">{title}</h1>
      <p className="max-w-[52ch]">{text}</p>
      {action}
    </div>
  );
  const stylesNotice = (
    <div className="mx-3 mt-4 flex flex-wrap items-center gap-3 text-sm text-ink-label" role="status">
      <p>{t("demoStylesUnavailable")}</p>
      <Button variant="outline" size="sm" onClick={retryAll}>{t("retry")}</Button>
    </div>
  );
  let view: ReactNode = null;
  if (state.status === "not_found") {
    view = notice(t("notFoundTitle"), t(state.what === "component" ? "componentNotFound" : "pageNotFound"),
      <a className={cn(buttonVariants({ variant: "outline" }), "mt-1.5 min-h-9 narrow:min-h-11")} href={canonicalBrowseHash(["chat-widget"])}>{t("backWidget")}</a>);
  } else if (state.status === "failed") {
    view = notice(t("loadFailure"), translateApiError(language, state.code, state.statusCode),
      <Button variant="outline" className="mt-1.5 min-h-9 narrow:min-h-11" onClick={retryAll}>{t("retry")}</Button>, "alert");
  } else if (state.status === "loading" && (!loaded || state.slow)) {
    view = <div className={centered} role="status" aria-live="polite"><p>{t("loading")}</p></div>;
  } else if (loaded) {
    const { page: shown, bootstrap } = loaded;
    if (shown.kind === "browse" && loaded.components) {
      view = <AtlasBrowse bootstrap={bootstrap} components={loaded.components} filterIds={shown.filterIds} preferences={preferences} sheets={sheets} language={language} query={query} onClearFilters={() => goTo(canonicalBrowseHash([]))} />;
    } else if (shown.kind === "component" && loaded.detail) {
      const context = detailBrowseContext(lastBrowse.current, bootstrap.navigation);
      view = <AtlasDetail record={loaded.detail as ComponentRecord} bootstrap={bootstrap} backHash={context.href} scopeLabel={browseTitle(bootstrap.navigation, context.filterIds, language)} preferences={preferences} sheets={sheets} language={language} />;
    }
  }

  const items = (
    <ItemNavigation loaded={loaded} filterIds={filterIds} preferences={preferences} setPreference={setPreference} language={language} query={query} setQuery={setQuery} currentId={page?.kind === "component" ? page.id : null} />
  );

  return (
    <div className="text-ink">
      {/* One rail: the "Available in" filters over the components they leave. On a narrow window
          it is the workspace menu, which also holds Settings, so it stays (empty) while there is
          no catalogue. */}
      <WorkspaceRail label={t("workspaceNavigation")} className="flex flex-col bg-rail wide:fixed wide:inset-y-0 wide:left-(--workspace-left) wide:z-60 wide:w-[260px] wide:overflow-hidden wide:border-r wide:border-border">
        {catalogueShown ? (
          <>
            <AtlasFilters bootstrap={loaded?.bootstrap ?? null} filterIds={filterIds} language={language} />
            <nav className="mt-4 flex min-h-0 flex-1 flex-col border-t border-border" aria-label={t("itemNavigation")}>{items}</nav>
          </>
        ) : null}
      </WorkspaceRail>
      <main
        ref={viewRef}
        id="view"
        className="@container min-w-0 wide:ml-[260px]"
        aria-busy={state.status === "loading"}
        inert={state.status === "loading" && Boolean(loaded) ? true : undefined}
      >
        {catalogueShown ? <AtlasPreviewBar preferences={preferences} setPreference={setPreference} language={language} sheets={sheets} onTokens={openTokens} tokensButtonRef={tokensButtonRef} tokensOpen={tokensOpen} /> : null}
        {/* The data page says it already when everything failed. */}
        {sheetsError && catalogueShown && state.status !== "failed" ? stylesNotice : null}
        {view}
      </main>
      {/* Design tokens: a large sheet over the list or detail, which stay as they are underneath.
          The close button, Escape or a click outside closes it. */}
      <Dialog open={tokensOpen} onOpenChange={(open) => { if (!open) closeTokens(); }}>
        <DialogContent
          showCloseButton={false}
          // The button beside Style, in the row above the page at every width.
          finalFocus={tokensButtonRef}
          className="flex max-h-[calc(100dvh-48px)] w-[min(1180px,calc(100%-48px))] max-w-none flex-col gap-0 overflow-hidden rounded-2xl bg-page p-0 text-base text-ink sm:max-w-none phone:max-h-[calc(100dvh-24px)] phone:w-[calc(100%-24px)] phone:rounded-xl"
        >
          <div className="flex flex-none items-center justify-between gap-4 border-b border-border bg-paper py-3 pr-3 pl-6 phone:pl-4">
            <DialogTitle className="text-xl leading-snug font-semibold">{t("designTokens")}</DialogTitle>
            <DialogClose render={<Button variant="ghost" size="icon" className="size-9 rounded-lg narrow:size-11" />} aria-label={t("close")}>
              <X size={18} aria-hidden="true" />
            </DialogClose>
          </div>
          <div className="tokens-sheet-content @container min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {sheets ? (
              <AtlasTokens sheets={sheets} preferences={preferences} language={language} onPack={(pack) => setPreference("pack", pack)} />
            ) : sheetsError ? stylesNotice : (
              <div className="p-6 text-ink-label" role="status" aria-live="polite"><p>{t("loading")}</p></div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
