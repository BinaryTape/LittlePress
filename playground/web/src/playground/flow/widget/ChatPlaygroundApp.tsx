import { readA2uiSurfaceState } from "@littlepress/renderer-web";
import { A2uiSurface, type A2uiActionHandler } from "@littlepress/renderer-web/react";
import {
  LayoutGrid,
  Monitor,
  Smartphone,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Composer, ComposerExample, composerText, exampleShown, putExample, takesExample } from "../../Composer";
import { NativePreview, previewToolbar } from "../../NativePreview";
import { nativePreviewCache } from "../../nativePreviewCache";
import type { NativePreviewRenderer, SwiftuiPreviewAccess } from "../../nativePreviewApi";
import { SwiftuiUnavailable, useSwiftuiPreviewAccess } from "../../SwiftuiPreviewAccess";
import type {
  ChatHistoryEntry,
  ChatRunTiming,
  ServiceCompareRun,
  WidgetFootprint,
  WidgetScenario,
} from "./chatPlaygroundTypes";
import { useChatPlaygroundController } from "./useChatPlaygroundController";
import { useInterfaceLanguage, useUiText } from "../../../shared/useInterfaceLanguage";
import { IsolatedPreview } from "../../../shared/preview/IsolatedPreview";
import { widgetSurfaceSheets } from "../../surfacePreview";
import { SegmentedControl, type Segment } from "../../../shared/SegmentedControl";
import { PlaygroundNavigation } from "../../PlaygroundNavigation";
import { LibraryRailHead, LibrarySearch, PresetEntry, PresetSwitcher, usePresetArrowKeys } from "../../PlaygroundLibrary";
import { HistoryFeedback, HistoryLibrary } from "../history/HistoryLibrary";
import { EmptyStart } from "../EmptyStart";
import { useWorkspaceChrome, WorkspaceRail } from "../../../shared/WorkspaceChrome";
import { RunDiagnosticsButton } from "../../diagnostics/DiagnosticView";
import { OptionsPanel, useOptionsPanel } from "../options/OptionsPanel";
import { OptionsFacts } from "../options/OptionsFacts";

import { ServiceUsage } from "../ServiceUsage";
import { useRunUsage } from "../runUsage.ts";
import { PreviewTheme } from "../PreviewTheme";
import { ComposerModel, ModelCatalogProblem, modelCatalogProblem, modelChoiceProblem } from "../../ServiceModelPicker";
import { modelShortName } from "../serviceModels.ts";
import { MenuSelect } from "../../MenuSelect";
import { RunSettings } from "../options/RunSettings";
import { RunFacts } from "../RunFacts";
import { serviceFailureText } from "../serviceStream.ts";
import { KeyTroubleAction } from "../KeyTroubleAction";
import { materialSourceNote, materialSourcesFactNote, materialSourcesLabel, type MaterialSource } from "../materialNote.ts";
import type { ServiceWidgetActionTarget } from "./serviceWidgetGeneration.ts";

type PreviewRenderer = "web" | "compose" | "swiftui" | "all";

/** The widget's width on a wide host; on a phone it always takes the full width. */
function footprintWidth(footprint: WidgetFootprint): string {
  return { narrow: "max-w-[380px]", medium: "max-w-[560px]", wide: "max-w-[840px]" }[footprint];
}
const widgetHost = "chat-widget-host mx-auto min-h-[100px] w-full transition-[max-width] duration-160 motion-reduce:transition-none phone:max-w-full";
const badge = "flex-none rounded-full bg-muted px-2 py-0.5 text-xs whitespace-nowrap text-muted-foreground";
const notice = "mx-auto mt-3 w-[min(840px,100%)] rounded-lg border px-3 py-2.5 text-xs leading-normal [overflow-wrap:anywhere]";

/** SwiftUI is always listed; "Show all" only where SwiftUI previews are drawn (`useSwiftuiPreviewAccess`). */
function RendererSwitch({ value, onChange, swiftuiEnabled }: { value: PreviewRenderer; onChange: (value: PreviewRenderer) => void; swiftuiEnabled: boolean }) {
  const t = useUiText();
  const segments: Segment<PreviewRenderer>[] = [
    { value: "web", label: "Web", icon: <Monitor size={14} aria-hidden="true" /> },
    { value: "compose", label: "Compose", icon: <Smartphone size={14} aria-hidden="true" /> },
    { value: "swiftui", label: "SwiftUI", icon: <Smartphone size={14} aria-hidden="true" /> },
    ...(swiftuiEnabled ? [
      { value: "all", label: t("Show all", "一起显示"), icon: <LayoutGrid size={14} aria-hidden="true" /> },
    ] as Segment<PreviewRenderer>[] : []),
  ];
  return <SegmentedControl className="mb-4 @max-[380px]/chat-preview:flex-wrap @max-[380px]/chat-preview:justify-center @max-[380px]/chat-preview:gap-1 @max-[380px]/chat-preview:[&>button]:rounded-lg! @max-[380px]/chat-preview:[&>button]:border!" label={t("Preview renderer", "预览渲染器")} value={value} onChange={onChange} segments={segments} />;
}

function PreviewContent({ renderer, surface, swiftui, children }: { renderer: PreviewRenderer; surface: Record<string, unknown>; swiftui: SwiftuiPreviewAccess; children: ReactNode }) {
  const t = useUiText();
  if (renderer === "web") return children;
  // Not offered to this reader or not here: say so instead of asking a service that cannot draw it.
  if (renderer === "swiftui" && swiftui !== "preview") return swiftui ? <SwiftuiUnavailable /> : null;
  if (renderer !== "all") return <NativePreview key={renderer} renderer={renderer} surface={surface} />;
  return (
    // A wide transcript shows the three side by side, each scaled down, with toolbars of one height.
    <div className="chat-preview-all grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] items-start gap-6 @min-[900px]/chat-preview:grid-cols-3 @min-[900px]/chat-preview:gap-5 [&>section]:min-w-0 @min-[900px]/chat-preview:[&>section]:[zoom:0.85] @min-[900px]/chat-preview:[&_.compose-preview-toolbar]:grid @min-[900px]/chat-preview:[&_.compose-preview-toolbar]:min-h-16 @min-[900px]/chat-preview:[&_.compose-preview-toolbar]:grid-cols-[minmax(0,1fr)_auto]" aria-label={t("All renderer previews", "所有渲染器预览")}>
      <section aria-label={t("Web preview", "Web 预览")}><div className={previewToolbar}>{t("Web preview", "Web 预览")}</div>{children}</section>
      <section aria-label={t("Compose preview", "Compose 预览")}><NativePreview renderer="compose" surface={surface} /></section>
      <section aria-label={t("SwiftUI preview", "SwiftUI 预览")}><NativePreview renderer="swiftui" surface={surface} /></section>
    </div>
  );
}

function FootprintSwitch({
  value,
  onChange,
}: {
  value: WidgetFootprint;
  onChange: (value: WidgetFootprint) => void;
}) {
  const t = useUiText();
  return (
    <SegmentedControl
      look="fill"
      label={t("Widget footprint", "组件宽度")}
      value={value}
      onChange={onChange}
      segments={[
        { value: "narrow", label: t("Narrow", "窄") },
        { value: "medium", label: t("Medium", "中") },
        { value: "wide", label: t("Wide", "宽") },
      ]}
    />
  );
}

function CompareSurface({
  run,
  footprint,
  renderer,
  swiftui,
  pack,
  actionHandlerFor,
}: {
  run: ServiceCompareRun;
  footprint: WidgetFootprint;
  renderer: PreviewRenderer;
  swiftui: SwiftuiPreviewAccess;
  pack?: string;
  actionHandlerFor: (target: ServiceWidgetActionTarget) => A2uiActionHandler;
}) {
  const t = useUiText();
  const visibleArtifact = run.status === "running" || run.status === "completed" ? run.artifact : null;
  const state = visibleArtifact ? readA2uiSurfaceState(visibleArtifact) : null;
  return (
    <article className="min-w-0 rounded-lg border border-border bg-background p-4">
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="grid min-w-0 gap-0.5">
          <strong className="text-sm font-semibold [overflow-wrap:anywhere]">{run.modelId}</strong>
          <small className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{run.requestId}</small>
        </div>
        <span className={cn(badge, "shrink-0")}>{run.status}</span>
      </header>
      {state && visibleArtifact ? (
        <div className={cn(widgetHost, footprintWidth(footprint))} style={renderer === "all" || renderer === "compose" ? { maxWidth: "none" } : undefined}>
          <PreviewContent renderer={renderer} surface={visibleArtifact} swiftui={swiftui}><IsolatedPreview sheets={widgetSurfaceSheets()}><A2uiSurface
            state={state}
            layout="flow"
            pack={pack}
            actionHandler={run.status === "completed" && run.runId ? actionHandlerFor({
              requestId: run.requestId,
              runId: run.runId!,
              artifactId: visibleArtifact.artifact_id,
            }) : undefined}
          /></IsolatedPreview></PreviewContent>
        </div>
      ) : run.failure ? (
        <div className="grid gap-1.5">
          <p className="rounded-lg border border-error-border bg-error-surface p-3 text-xs text-error" role="alert">{serviceFailureText(run.failure, t)}</p>
          <KeyTroubleAction failure={run.failure} />
        </div>
      ) : (
        <p className="rounded-lg border border-dashed border-input p-6 text-center text-xs text-muted-foreground" role="status">{t("Generating…", "正在生成…")}</p>
      )}
      {run.failure && state ? (
        <div className="mt-2 grid gap-1.5">
          <p className="text-xs text-error" role="alert">{serviceFailureText(run.failure, t)}</p>
          <KeyTroubleAction failure={run.failure} />
        </div>
      ) : null}
      {run.materialSource && state ? <p className="chat-material-note mt-2 text-xs text-muted-foreground">{materialSourceNote(run.materialSource, t)}</p> : null}
      <footer className="mt-2.5 grid gap-2 text-xs text-muted-foreground">
        <span>{t("Run ID", "运行 ID")}: {run.runId ?? "—"}</span>
        <RunDiagnosticsButton runId={run.runId} label={run.modelId} />
        <ServiceUsage product="widget" runId={run.status === "running" ? null : run.runId} autoLoad={run.serverTerminal} resultAvailable={run.status === "completed"} />
      </footer>
    </article>
  );
}

/** Where the input came from, the observed time and the model behind the widget, with this run's state. */
function RunSummary({
  timing,
  stage,
  model,
  status,
  failed,
  materialSources = [],
}: {
  timing: ChatRunTiming;
  stage: string;
  model: string;
  status: string;
  failed: boolean;
  /** Where the material came from when a question was sent alone; one per column when comparing. */
  materialSources?: readonly MaterialSource[];
}) {
  const t = useUiText();
  // A run opened from history has no browser timing: it is finished, not running.
  const fromModel = materialSourcesLabel(materialSources, t);
  return (
    <RunFacts failed={failed} facts={[
      fromModel
        ? { label: t("Input", "输入"), value: fromModel, note: materialSourcesFactNote(materialSources, t) }
        : { label: t("Input", "输入"), value: t("Provided materials", "提供的材料"), note: t("Sent through the official contract", "通过正式契约发送") },
      { label: t("Observed total", "观测总计"), value: timing.observedTotalMs === null ? failed || stage === "complete" ? "—" : t("Running", "运行中") : `${timing.observedTotalMs} ms`, note: t("Browser to final event", "从浏览器请求到最终事件") },
      { label: t("Model", "模型"), value: model, note: status, status: true },
    ]} />
  );
}

const fieldLabel = "grid min-w-0 gap-1.5 [&>span]:text-xs [&>span]:font-medium [&>span]:text-muted-foreground";

function JsonEditor({ label, value, onChange, placeholder, className }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  className?: string;
}) {
  return (
    <label className={fieldLabel}>
      <span>{label}</span>
      <Textarea
        className={cn("max-h-[330px] min-h-[150px] resize-y bg-background font-mono leading-relaxed [overflow-wrap:anywhere] md:text-xs", className)}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        rows={10}
      />
    </label>
  );
}

export function ChatPlaygroundApp() {
  const [previewPack, setPreviewPack] = useState("");
  const t = useUiText();
  const language = useInterfaceLanguage();
  // The library is the workspace menu on a narrow window; a chosen preset or run closes it.
  const { setMenuOpen } = useWorkspaceChrome();
  const closeLibrary = useCallback(() => setMenuOpen(false), [setMenuOpen]);
  const controller = useChatPlaygroundController({ closeLibrary });
  const [previewRenderer, setPreviewRenderer] = useState<PreviewRenderer>("web");
  const swiftuiAccess = useSwiftuiPreviewAccess();
  const swiftuiEnabled = swiftuiAccess === "preview";
  const transcriptRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  // Options: a column on the right on a wide window, a bottom sheet at 900 px and below.
  const options = useOptionsPanel();
  const [optionsTab, setOptionsTab] = useState<"run" | "materials">("run");
  const [shellElement, setShellElement] = useState<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLElement>(null);
  const {
    filteredScenarios,
    presetIndex,
    navigatePreset,
    adjacentPresetResults,
    scenarioCount,
    presetBootstrapDone,
    selectedScenario,
    serviceModels,
    serviceModelId,
    setServiceModelId,
    loadModelsForService,
    compareModelIds,
    setCompareModelIds,
    canRunService,
    canCompareService,
    footprint,
    setFootprint,
    userMessage,
    setUserMessage,
    instructions,
    setInstructions,
    answerText,
    setAnswerText,
    dataText,
    setDataText,
    search,
    setSearch,
    libraryTab,
    setLibraryTab,
    stage,
    stageDetail,
    isRunning,
    error,
    presentation,
    result,
    serviceArtifact,
    serviceRequest,
    serviceRunId,
    serviceIdentity,
    serviceRunTerminal,
    savedModel,
    isSavedResult,
    compareRuns,
    surfaceState,
    surfaceViewRevision,
    handleInputChange,
    actionHandler,
    actionHandlerFor,
    actionNote,
    actionError,
    materialSource,
    timing,
    runHistory,
    openedHistoryId,
    restoredHistory,
    restoredUsage,
    openHistory,
    removeHistory,
    selectScenario,
    startNewRun,
    generate,
    compareModels,
    cancelRun,
    followUpContext,
  } = controller;
  // Where the material came from when a question was sent alone: one per column when comparing.
  const materialSources: MaterialSource[] = compareRuns.length > 0
    ? compareRuns.flatMap((run) => run.materialSource ? [run.materialSource] : [])
    : materialSource ? [materialSource] : [];

  usePresetArrowKeys(libraryTab === "presets" && Boolean(selectedScenario), navigatePreset, ".options-panel");

  useEffect(() => {
    const abort = new AbortController();
    const shown: NativePreviewRenderer[] = previewRenderer === "all"
      ? ["compose", "swiftui"] : previewRenderer === "web" ? [] : [previewRenderer];
    // Where SwiftUI is not drawn, its tab shows SwiftuiUnavailable; never ask its service.
    const renderers = shown.filter((renderer) => renderer !== "swiftui" || swiftuiEnabled);
    // Debounce scrubbing; prefetch only the default canvas of existing outputs. The two
    // Fold canvases render on demand so adjacent presets do not triple background work.
    const timer = window.setTimeout(() => {
      for (const renderer of renderers) {
        void (async () => {
          for (const adjacent of adjacentPresetResults) {
            if (abort.signal.aborted) return;
            try { await nativePreviewCache.load(renderer, adjacent as unknown as Record<string, unknown>, abort.signal); }
            catch { /* A failed speculative preview is retried when opened. */ }
          }
        })();
      }
    }, 200);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [adjacentPresetResults, previewRenderer, swiftuiEnabled]);

  // Let the scroll range follow the current renderer, including shorter previews.
  const changePreviewRenderer = (renderer: PreviewRenderer) => {
    if (renderer === previewRenderer) return;
    setPreviewRenderer(renderer);
  };

  useEffect(() => {
    if (!result && !serviceArtifact && compareRuns.length === 0) return;
    const frame = window.requestAnimationFrame(() => {
      const transcript = transcriptRef.current;
      transcript?.scrollTo({ top: transcript.scrollHeight, behavior: "auto" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [compareRuns.length, footprint, result, serviceArtifact]);

  const showAssistant = isRunning || Boolean(result) || Boolean(serviceArtifact) || compareRuns.length > 0 || Boolean(error);
  const hasInlineError = surfaceState
    ? Object.values(surfaceState.components).some(
        (component) => component.component === "LPAsyncState_Default" && component.state === "error",
      )
    : false;
  // The model behind what is on screen: both compared models (sent by name; each column shows its
  // own usage), the model Cloud reports in a finished run's usage once it arrives, the saved
  // result's model, or the model the run was started with (the picker is locked while running).
  // For the deployment default that last one is only what the loaded catalog said.
  const finishedUsage = useRunUsage("widget", !isRunning && serviceRunTerminal && compareRuns.length === 0 ? serviceRunId : null, restoredUsage);
  const runModel = compareRuns.length > 0
    ? compareRuns.map((run) => run.modelId).join(" / ")
    : finishedUsage?.model
      ?? savedModel
      ?? (serviceIdentity?.engine === "offline"
        ? t("Engine (offline)", "离线引擎")
        : serviceIdentity?.modelId
          ?? (serviceIdentity?.engine === "live"
            ? t("Deployment default", "部署默认")
            : serviceArtifact || serviceRequest
              ? t("Model unknown", "模型未知")
              : serviceModels.kind === "ready"
                ? serviceModels.engine === "offline"
                  ? t("Engine (offline)", "离线引擎")
                  : serviceModels.defaults.widget ?? t("Select a model", "请选择模型")
                : t("Reading models…", "正在读取模型…")));
  const runStatus = isRunning
    ? t("In progress", "进行中")
    : stage === "cancelled"
      ? t("Cancelled", "已取消")
    : stage === "failed"
      ? t("Failed", "失败")
    : stage === "interrupted"
      ? t("Terminal state unknown", "最终状态未知")
      : isSavedResult
        ? t("Saved result", "已保存的结果")
        : result || serviceArtifact || compareRuns.length > 0
          ? t("Complete", "已完成")
          : t("Waiting to run", "等待运行");

  // Two models side by side: the next send compares them again with the Left and Right models
  // in Options, so the single model is neither shown nor read. Changing the question, opening a
  // preset or history, or New widget clears the comparison and brings the single model back.
  const comparing = compareRuns.length > 0;
  // A setting that keeps Run unavailable is said in one line above the composer: a problem with
  // the model list or the compared models is fixed in Options (the button
  // gets a dot), a model choice in the composer's model menu.
  const optionsProblem = modelCatalogProblem(serviceModels, t);
  const choiceProblem = comparing ? null : modelChoiceProblem(serviceModels, serviceModelId, "widget", t);
  const compareProblem = comparing && !canCompareService
    ? t("Comparison needs two different models from a live deployment.", "正式对比需要在线部署中的两个不同模型。")
    : null;
  const settingsProblem = optionsProblem ?? choiceProblem ?? compareProblem;
  const settingsNoteId = "widget-run-settings-note";
  const example = t("Find a quiet restaurant for two tomorrow night and show me times I can book.", "帮我找一家适合两个人明晚安静用餐的餐厅，并显示可预订的时间。");
  const showExample = userMessage === "" && !isRunning;
  const runOff = userMessage.trim().length < 1 || (comparing ? !canCompareService : !canRunService);
  const run = () => void (comparing ? compareModels() : generate());

  // Options: the run (its settings, theme, footprint, IDs, usage, diagnostics, comparison) and
  // the materials sent with the request.
  const runTab = (
    <>
      <RunSettings>
        <ModelCatalogProblem state={serviceModels} onRetry={loadModelsForService} disabled={isRunning} />
      </RunSettings>
      <PreviewTheme value={previewPack} onChange={setPreviewPack} />
      <div className={fieldLabel}>
        <span>{t("Footprint", "宽度")}</span>
        <FootprintSwitch value={footprint} onChange={setFootprint} />
      </div>
      <OptionsFacts label={t("Run IDs", "运行 ID")} rows={[
        [t("Generation", "生成方式"), materialSourcesLabel(materialSources, t) ?? t("Provided materials", "提供的材料")],
        [t("Request ID", "请求 ID"), serviceRequest?.request_id ?? null],
        [t("Run ID", "运行 ID"), serviceRunId],
        [t("Observed total", "观测总计"), timing.observedTotalMs === null ? null : `${timing.observedTotalMs} ms`],
      ]} />
      <ServiceUsage product="widget" runId={!isRunning ? serviceRunId : null} autoLoad={serviceRunTerminal} resultAvailable={Boolean(serviceArtifact)} usage={restoredUsage} />
      <RunDiagnosticsButton runId={serviceRunId} label="Widget" />
      {serviceModels.kind === "ready" && serviceModels.engine === "live" ? (
        <section className="grid gap-2" aria-label={t("Compare two models", "对比两个模型")}>
          <strong className="text-sm font-semibold">{t("Compare two formal requests", "对比两个正式请求")}</strong>
          {([0, 1] as const).map((index) => {
            const label = index === 0 ? t("Left model", "左侧模型") : t("Right model", "右侧模型");
            return (
              <div key={index} className={fieldLabel}>
                <span>{label}</span>
                <MenuSelect
                  label={label}
                  value={compareModelIds[index]}
                  items={serviceModels.models.map((model) => ({
                    value: model.id,
                    label: modelShortName(model),
                    badge: model.id === serviceModels.defaults.widget ? t("Default", "默认") : undefined,
                    detail: model.id,
                  }))}
                  placeholder={t("Select a model", "请选择模型")}
                  title={compareModelIds[index] ?? undefined}
                  disabled={isRunning}
                  onChange={(value) => setCompareModelIds((current) => {
                    const next: [string | null, string | null] = [...current];
                    next[index] = value;
                    return next;
                  })}
                />
              </div>
            );
          })}
          <Button variant="outline" className="h-auto min-h-10 whitespace-normal" onClick={() => void compareModels()} disabled={isRunning || userMessage.trim().length < 1 || !canCompareService}>
            {t("Compare selected models", "对比所选模型")}
          </Button>
          {!canCompareService ? <p className="text-xs text-muted-foreground">{t("Comparison needs two different models from a live deployment.", "正式对比需要在线部署中的两个不同模型。")}</p> : null}
        </section>
      ) : (
        <p className="text-xs text-muted-foreground">{t("Comparison is unavailable for the offline engine.", "离线引擎不能进行模型对比。")}</p>
      )}
    </>
  );
  const materialsTab = (
    <>
      <label className={fieldLabel}>
        <span>{t("Answer · optional", "已有答案 · 可选")}</span>
        <Textarea value={answerText} onChange={(event) => setAnswerText(event.target.value)}
          placeholder={t("Existing analysis, including its limitations.", "已有分析，以及结论成立的条件。")}
          className="min-h-[120px] bg-background leading-normal md:text-xs" />
      </label>
      <JsonEditor label={t("Data · optional JSON", "数据 · 可选 JSON")} value={dataText}
        onChange={setDataText} placeholder={'{"sales_today":{"result":{"revenue":120000}}}'} className="min-h-[250px]" />
      <label className={fieldLabel}>
        <span>{t("Instructions · optional", "展示要求 · 可选")}</span>
        <Textarea className="min-h-[78px] bg-background leading-normal md:text-xs" value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
          placeholder={t("Reader, focus, length, or presentation requirements.", "读者、重点、篇幅或展示方式。")}
          rows={3} />
      </label>
      <OptionsFacts rows={[
        [t("Capabilities", "能力"), <>{presentation?.allowed_actions.length ?? 0} {t("registered", "项已注册")}</>],
        [t("Required actions", "必需操作"), presentation?.required_actions.length ?? 0],
      ]} />
    </>
  );

  // Options as a column (wide windows) gives the page a third grid track.
  const optionsColumn = options.open && !options.narrow;
  const switcherShown = libraryTab === "presets" && Boolean(selectedScenario);

  return (
    <div ref={setShellElement} className="relative grid h-workspace min-w-0 grid-rows-[minmax(0,1fr)] overflow-hidden">
      <div
        className={cn("relative grid min-h-0 min-w-0 overflow-hidden", optionsColumn
          ? "grid-cols-[260px_minmax(0,1fr)_344px]"
          : "grid-cols-[260px_minmax(0,1fr)] narrow:grid-cols-1")}
      >
        <WorkspaceRail
          label={t("Preset and history library", "预设与历史库")}
          menuLabel={t("Presets and history", "预设与历史")}
          className="flex min-h-0 min-w-0 flex-col border-r border-border bg-rail"
          railRef={railRef}
          initialFocus={() => railRef.current?.querySelector<HTMLElement>(".chat-scenario[aria-pressed='true']") ?? railRef.current?.querySelector<HTMLElement>("button, input, select") ?? null}
        >
          <PlaygroundNavigation current="widget" />
          <LibraryRailHead
            newLabel={t("New widget", "新建组件")}
            onNew={() => {
              // An empty request box with focus in it, as on the Report page; the menu gets out of the way.
              startNewRun();
              closeLibrary();
              window.requestAnimationFrame(() => composerRef.current?.focus());
            }}
            tab={libraryTab}
            onTabChange={setLibraryTab}
          />

          {libraryTab === "presets" ? (
            <>
              <LibrarySearch total={scenarioCount} value={search} onChange={setSearch} />
              <nav className="min-h-0 flex-1 overflow-auto px-2 pb-4 scrollbar-thin scrollbar-thumb-input" aria-label={t("Natural request presets", "自然语言请求预设")}>
                {filteredScenarios.map((scenario) => (
                  <PresetEntry
                    key={scenario.id}
                    title={scenario.title}
                    active={selectedScenario?.id === scenario.id}
                    onSelect={() => selectScenario(scenario)}
                  />
                ))}
                {presetBootstrapDone && scenarioCount > 0 && filteredScenarios.length === 0 ? (
                  <p className="px-2.5 py-4 text-xs text-muted-foreground [overflow-wrap:anywhere]" role="status">{t(`No preset matches “${search.trim()}”.`, `没有符合“${search.trim()}”的预设。`)}</p>
                ) : null}
              </nav>
            </>
          ) : (
            <HistoryLibrary history={runHistory} selected={openedHistoryId}
              open={(id) => { void openHistory(id); }} remove={(id) => { void removeHistory(id); }} />
          )}
        </WorkspaceRail>

        {/* The result fades out under the composer at the bottom, fully hidden from its status line down. */}
        <main className={cn("chat-workbench relative grid min-h-0 min-w-0 overflow-hidden after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:z-10 after:h-[190px] after:bg-linear-to-b after:from-background/0 after:to-background after:to-[40px]", switcherShown && "grid-rows-[auto_minmax(0,1fr)]")}>
          {switcherShown && selectedScenario ? (
            <PresetSwitcher
              className="mx-4 mt-2 max-w-[min(620px,calc(100%-32px))] justify-self-center"
              title={selectedScenario.title}
              canPrevious={presetIndex > 0}
              canNext={presetIndex >= 0 && presetIndex < filteredScenarios.length - 1}
              onStep={navigatePreset}
            />
          ) : null}
          <section
            ref={transcriptRef}
            className={cn("chat-transcript @container/chat-preview min-h-0 min-w-0 overflow-auto pb-[200px] scroll-pb-[200px] scrollbar-thin scrollbar-thumb-input phone:pb-[208px] phone:scroll-pb-[208px]",
              switcherShown ? "pt-5" : "pt-14",
              optionsColumn ? "px-[clamp(12px,3vw,32px)]" : "px-[clamp(20px,5vw,70px)] phone:px-3")}
            aria-label={t("Widget conversation preview", "对话组件预览")}
          >
            <HistoryFeedback notice={runHistory.notice} retry={() => { void runHistory.retry(); }} />
            {restoredHistory && <p className="mx-4 my-2 text-sm text-muted-foreground" role="status">{t("Restored from history. Generate again to use business actions.", "已从历史恢复。请重新生成后使用业务操作。")}</p>}
            {!showAssistant ? (
              <EmptyStart className="min-h-full" title={t("What should the agent help with?", "想让 Agent 帮你做什么？")} />
            ) : (
              <>
                {/* A next step picked from the previous card: the question it followed on from, above the pick. */}
                {followUpContext ? <p className="chat-follow-up-context mx-auto mb-1.5 w-[min(840px,100%)] truncate px-1 text-right text-xs text-muted-foreground">{t(`Following on from: ${followUpContext.previous}`, `接着：${followUpContext.previous}`)}</p> : null}
                <div className="chat-user-turn mx-auto mb-7 flex w-[min(840px,100%)] justify-end px-1 phone:mb-6" aria-label={t("Your message", "你的消息")}>
                  <p className="max-w-[min(76%,560px)] rounded-3xl rounded-br-md bg-muted px-4 py-2.5 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] phone:max-w-[90%] phone:px-3.5">{userMessage}</p>
                </div>

                <div className="chat-assistant-turn mx-auto w-[min(1040px,100%)]">
                  {presentation || isRunning || serviceArtifact || result ? <RunSummary timing={timing} stage={stage} model={runModel} status={runStatus} failed={stage === "failed"} materialSources={materialSources} /> : null}

                  {result || serviceArtifact || compareRuns.length > 0 ? <RendererSwitch swiftuiEnabled={swiftuiEnabled} value={previewRenderer} onChange={changePreviewRenderer} /> : null}

                  <div>
                  {compareRuns.length > 0 ? (
                    <div className="mx-auto grid w-[min(1040px,100%)] grid-cols-2 items-start gap-4 phone:grid-cols-1">
                      {stage === "interrupted" ? <p className="col-span-full text-xs text-muted-foreground" role="status">{stageDetail}</p> : null}
                      {compareRuns.map((run) => <CompareSurface key={run.requestId} run={run} footprint={footprint} renderer={previewRenderer} swiftui={swiftuiAccess} pack={previewPack || undefined} actionHandlerFor={actionHandlerFor} />)}
                    </div>
                  ) : (
                    <div
                      className={cn(widgetHost, `footprint-${footprint}`, footprintWidth(footprint), isRunning && "cursor-progress")}
                      style={previewRenderer === "all" || previewRenderer === "compose" ? { maxWidth: "none" } : undefined}
                      data-loading={isRunning ? "true" : "false"}
                      data-surface-id={surfaceState?.surfaceId ?? undefined}
                      data-model={result?.trace.usage.model ?? (serviceArtifact ? runModel : undefined)}
                      data-repair-count={result?.repair_count ?? undefined}
                    >
                      {!surfaceState && isRunning ? (
                        <div className="grid min-h-[220px] content-center gap-2 rounded-lg border border-dashed border-input bg-background p-6 text-center text-muted-foreground" role="status">
                          <small className="text-xs font-semibold uppercase">LittlePress</small>
                          <strong className="text-lg font-medium text-foreground">{t("Authoring the Widget", "正在创作组件")}</strong>
                          <span className="text-xs">{stageDetail}</span>
                        </div>
                      ) : surfaceState ? (
                        <PreviewContent renderer={(result || serviceArtifact) && !isRunning ? previewRenderer : "web"} surface={serviceArtifact ?? result ?? {}} swiftui={swiftuiAccess}><IsolatedPreview sheets={widgetSurfaceSheets()}><A2uiSurface
                          key={surfaceViewRevision}
                          state={surfaceState}
                          pack={previewPack || undefined}
                          layout="flow"
                          onInputChange={handleInputChange}
                          actionHandler={actionHandler}
                        /></IsolatedPreview></PreviewContent>
                      ) : null}
                    </div>
                  )}
                  </div>

                  {materialSource && surfaceState ? <p className="chat-material-note mx-auto mt-3 w-fit max-w-[min(840px,100%)] px-1 text-center text-xs text-muted-foreground">{materialSourceNote(materialSource, t)}</p> : null}
                  {error && !hasInlineError ? <p className={cn(notice, "border-error-border bg-error-surface text-error")} role="alert">{error}</p> : null}
                  {actionNote ? <p className={cn(
                    "chat-action-note",
                    notice,
                    actionError
                      ? "border-error-border bg-error-surface text-error"
                      : "border-ok-border bg-ok-surface text-ok",
                  )} role={actionError ? "alert" : "status"}>{actionNote}</p> : null}
                </div>
              </>
            )}
          </section>

          <Composer
            className="chat-composer absolute inset-x-4 bottom-[calc(20px+env(safe-area-inset-bottom))] z-20 mx-auto w-[min(820px,calc(100%-32px))] phone:inset-x-2 phone:bottom-[calc(8px+env(safe-area-inset-bottom))] phone:w-[calc(100%-16px)]"
            boxLabel={t("Request composer", "请求输入区")}
            options={options}
            optionsAttention={Boolean(optionsProblem ?? compareProblem)}
            onOpenSettings={() => { setOptionsTab("run"); options.openPanel(); }}
            model={comparing ? null : (
              <ComposerModel
                state={serviceModels}
                value={serviceModelId}
                product="widget"
                onChange={setServiceModelId}
                disabled={isRunning}
                label={t("Widget model", "Widget 模型")}
                invalid={Boolean(choiceProblem)}
                describedBy={choiceProblem ? settingsNoteId : undefined}
              />
            )}
            running={isRunning}
            onStop={cancelRun}
            send={{
              label: t("Run", "运行"),
              title: comparing ? t("Compare the two models again", "再对比一次这两个模型") : t("Run request", "运行请求"),
              onClick: run,
              disabled: runOff,
            }}
            note={settingsProblem}
            noteId={settingsNoteId}
          >
            <div className="grid min-w-0">
              <textarea
                ref={composerRef}
                className={cn(composerText, "col-start-1 row-start-1", showExample && exampleShown)}
                aria-label={t("Ask LittlePress", "向 LittlePress 提问")}
                value={userMessage}
                onChange={(event) => setUserMessage(event.target.value)}
                onKeyDown={(event) => {
                  if (showExample && takesExample(event, userMessage)) {
                    event.preventDefault();
                    setUserMessage(example);
                    return;
                  }
                  // Like the Report composer: Enter sends, Shift + Enter makes a new line, and an
                  // Enter that picks an input method's candidate (Chinese, Japanese) sends nothing.
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    // Enter presses Run: nothing while Run is off (an empty box, a run setting to
                    // fix) or while a run is going, which another Enter must not restart and pay for.
                    if (!runOff && !isRunning) run();
                  }
                }}
                rows={2}
                enterKeyHint="send"
                placeholder={example}
              />
              {showExample ? <ComposerExample text={example} onUse={() => putExample(composerRef, example, setUserMessage)} /> : null}
            </div>
          </Composer>
        </main>

        <OptionsPanel
          options={options}
          container={shellElement}
          className="relative z-40"
          tab={optionsTab}
          onTabChange={setOptionsTab}
          tabs={[
            { value: "run", label: t("Run", "运行"), content: runTab },
            { value: "materials", label: t("Materials", "材料"), content: materialsTab },
          ]}
        />
      </div>
    </div>
  );
}
