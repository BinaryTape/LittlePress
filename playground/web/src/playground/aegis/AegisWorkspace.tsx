import { useEffect, useRef, useState } from "react";
import { PlaygroundNavigation } from "../PlaygroundNavigation";
import { AegisLive } from "./live/AegisLive";
import { pelicanGameHtml } from "./pelicanGame";
import { CityWalkWidget } from "./CityWalkWidget";
import { AegisGame, type GameId } from "./AegisGame";
import { PresetEntry } from "../PlaygroundLibrary";
import { Button } from "@/components/ui/button";
import { useUiText } from "../../shared/useInterfaceLanguage";
import { WorkspaceRail, useWorkspaceChrome } from "../../shared/WorkspaceChrome";
import { navigateWorkspace } from "../../shared/navigation";

/**
 * The original pelican example runs in an iframe sandboxed to scripts only (no same-origin
 * access, no forms, no navigation of this page).
 *
 * The game answers Space and a click. Until it has been clicked the keyboard belongs to this page,
 * so the page passes Space in as one fixed message; when a field, button or menu on the page has
 * focus, Space keeps its usual meaning there.
 */
function PelicanExample() {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, button, a, [contenteditable=''], [contenteditable='true'], [role='combobox'], [role='listbox']")) return;
      event.preventDefault();
      // The sandboxed document has an opaque origin, so "*" is the only target that reaches it.
      frame.current?.contentWindow?.postMessage("pelican:jump", "*");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <iframe
      ref={frame}
      title="Pelican Rider, a sandboxed Aegis program"
      srcDoc={pelicanGameHtml}
      sandbox="allow-scripts"
      className="aspect-[16/9] w-full max-w-[880px] rounded-xl border border-border bg-[#f7f6f2] shadow-float"
    />
  );
}

type AegisView = "assistant" | "city-walk" | "pelican" | GameId;

/**
 * The Aegis page. It opens on the assistant: a conversation on the left and, on the right, the
 * program the assistant wrote for it. The fixed examples stay in the rail; with one chosen, the
 * page shows that example.
 */
export function AegisWorkspace({ example = "assistant" }: { example?: AegisView }) {
  const t = useUiText();
  const [version, setVersion] = useState(0);
  const view: AegisView = example;
  const isGame = view === "neon-breaker" || view === "snake";
  const { setMenuOpen } = useWorkspaceChrome();
  const select = (next: AegisView) => {
    const url = new URL(window.location.href);
    url.pathname = "/playground/aegis";
    if (next !== "assistant") url.searchParams.set("example", next);
    else url.searchParams.delete("example");
    setMenuOpen(false);
    navigateWorkspace(`${url.pathname}${url.search}${url.hash}`);
  };
  const examples = (
    <div className={view === "city-walk" ? "w-full max-w-[760px]" : "w-full max-w-[880px]"}>
      <div className="mb-4 flex items-center justify-between gap-4">
        <p className="text-xs text-muted-foreground">{t("Interactive example · No model call", "交互示例 · 未调用模型")}</p>
        {!isGame ? <Button size="sm" variant="outline" onClick={() => setVersion(value => value + 1)}>{t("Reset example", "重置示例")}</Button> : null}
      </div>
      {view === "city-walk" ? <CityWalkWidget key={version} />
        : view === "pelican" ? <PelicanExample key={version} />
        : <AegisGame key={`${view}-${version}`} game={view as GameId} />}
    </div>
  );
  return (
    <div className="grid h-workspace grid-cols-[260px_minmax(0,1fr)] narrow:h-auto narrow:min-h-workspace narrow:grid-cols-1">
      <WorkspaceRail label={t("Playground sections", "Playground 分类")} className="flex flex-col border-r border-border bg-rail wide:min-h-dvh">
        <PlaygroundNavigation current="aegis" />
        <section className="px-2 pt-3" aria-label={t("Aegis views", "Aegis 视图")}>
          <PresetEntry title={t("Assistant", "助手")} active={view === "assistant"} onSelect={() => select("assistant")} />
          <h2 className="px-3 pt-4 pb-2 text-xs font-medium text-muted-foreground">{t("Examples", "示例")}</h2>
          <PresetEntry title={t("City walk", "城市漫游")} active={view === "city-walk"} onSelect={() => select("city-walk")} />
          <PresetEntry title={t("Pelican Rider", "鹈鹕骑车")} active={view === "pelican"} onSelect={() => select("pelican")} />
          <PresetEntry title={t("Neon Breaker", "星际砖阵")} active={view === "neon-breaker"} onSelect={() => select("neon-breaker")} />
          <PresetEntry title={t("Snake Garden", "贪吃蛇花园")} active={view === "snake"} onSelect={() => select("snake")} />
        </section>
      </WorkspaceRail>
      <main className="flex min-h-0 min-w-0 flex-col narrow:min-h-workspace">
        <h1 className="sr-only">Aegis</h1>
        {view === "assistant" ? <AegisLive /> : (
          <div className="flex min-h-0 flex-1 flex-col items-center gap-8 overflow-y-auto px-6 py-10 narrow:px-4 narrow:py-6">
            {examples}
          </div>
        )}
      </main>
    </div>
  );
}
