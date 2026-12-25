import type { A2uiSurfaceState } from "@littlepress/web";
import { A2uiSurface, type A2uiSurfaceHandle } from "@littlepress/web/react";
import { IsolatedPreview } from "../../../shared/preview/IsolatedPreview";
import { reportSurfaceSheets } from "../../surfacePreview";
import { SegmentedControl } from "../../../shared/SegmentedControl";
import type { ReportDocument, ReportIssue } from "@littlepress/playground-contracts/report-document";
import { Monitor, RotateCw, Smartphone } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useInterfaceLanguage, useUiText } from "../../../shared/useInterfaceLanguage";
import { HistoryEntry, LibraryEmpty, LibraryRailHead, LibrarySearch, PresetEntry, PresetSwitcher, usePresetArrowKeys } from "../../PlaygroundLibrary";
import { useWorkspaceChrome, WorkspaceRail } from "../../../shared/WorkspaceChrome";
import { PlaygroundNavigation } from "../../PlaygroundNavigation";
import { NativePreview } from "../../NativePreview";
import { SwiftuiUnavailable, useSwiftuiPreviewAccess } from "../../SwiftuiPreviewAccess";
import type { NativePreviewRenderer, SwiftuiPreviewAccess } from "../../nativePreviewApi";
import type { ReportLoadFailure } from "./reportLoader.ts";
import { formatClock } from "./reportFormat.ts";
import { failureButton, failureNotice, GenerateFailureNotice, ReportComposer, ReportRunDetails, ReportRunSettings, reportColumn, runModelText, sectionsWritten } from "./ReportGenerateTools.tsx";
import { filterReportPresets, orderReportPresets } from "./reportPresetCatalog.ts";
import { ReportChatAnswer } from "./ReportChatAnswer.tsx";
import { PresetProvenance, RequestSummaryView, sideHeading, sideSection } from "./ReportRequestSummary.tsx";
import { failureSummary, materialNoteText, materialSource, materialSourceText, problemText } from "./reportText.ts";
import { requestText, useReportGeneration, type DraftReport, type GeneratedReport, type PresetInput, type RequestSource, type RunProgress, type RunState } from "./useReportGeneration.ts";
import { useReportPresets, type OpenPreset } from "./useReportPresets.ts";
import { RunFacts, type RunFact } from "../RunFacts";

import { ServiceUsage } from "../ServiceUsage";
import { useRunUsage } from "../runUsage.ts";
import { RunDiagnosticsButton } from "../../diagnostics/DiagnosticView";
import { PreviewTheme } from "../PreviewTheme";
import { OptionsPanel, useOptionsPanel } from "../options/OptionsPanel";
import { OptionsFacts } from "../options/OptionsFacts";
import { HistoryFeedback, HistoryLibrary } from "../history/HistoryLibrary";
import { useLibraryTab } from "../history/useLibraryTab";
import { EmptyStart } from "../EmptyStart";

type Translate = (english: string, chinese: string) => string;

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function ReportContents({ document, t, onLocate, draft, uiLang }: {
  document: ReportDocument; t: Translate; onLocate: (componentId: string) => void; draft: RunProgress | null; uiLang: string;
}) {
  return (
    <nav className="report-toc @container my-4 border-y border-border py-2.5" aria-label={t("Sections", "章节")}>
      <ol className="list-decimal gap-6 pl-[1.7em] text-base text-muted-foreground @min-[600px]:columns-2">
        {document.sections.map((section) => (
          <li key={section.id} className="break-inside-avoid pl-0.5">
            <Button variant="ghost" className="h-auto min-h-9 justify-start px-2 py-1 text-left text-base font-normal whitespace-normal text-foreground hover:underline narrow:min-h-11" onClick={() => onLocate(section.target.component_id)}>{section.title}</Button>
          </li>
        ))}
        {/* While a draft is written, one row after the finished sections says it is unfinished.
            How many sections will follow is not known, so no room is kept for them: each one
            is listed once it exists. The row is as tall as a one-line entry. */}
        {draft ? (
          <li className="break-inside-avoid list-none [&>span]:min-h-9 narrow:[&>span]:min-h-11" aria-hidden="true">
            <span className="report-toc-writing -ml-[1.2em] flex w-fit max-w-full items-center overflow-hidden rounded-full border border-dashed border-input px-2.5 text-sm leading-snug text-ellipsis whitespace-nowrap text-muted-foreground" lang={uiLang}>
              {t("Unfinished · still being written", "未完成 · 还在写")}
            </span>
          </li>
        ) : null}
      </ol>
    </nav>
  );
}

/**
 * What the reader must check before trusting the report (`issues`), near the title, as a
 * Host shows it. A draft shows the issues written so far; each partial replaces the list.
 * No issues shows nothing: an empty list does not mean everything was checked, so the page
 * claims nothing either way.
 */
function ReportIssues({ issues, t, uiLang, lang }: { issues: ReportIssue[] | undefined; t: Translate; uiLang: string; lang: string | undefined }) {
  if (!issues || issues.length === 0) return null;
  return (
    <section className="report-issues mt-4 grid gap-2" aria-labelledby="report-issues-title">
      <h2 id="report-issues-title" className="text-sm font-semibold" lang={uiLang}>{t("Needs checking", "需要核实")}</h2>
      <ul className="grid list-disc gap-2 rounded-lg border border-warning-border bg-warning-surface py-3 pr-3 pl-7 text-sm leading-relaxed [overflow-wrap:anywhere]" lang={lang}>
        {issues.map((issue, index) => <li key={index}>{issue.message}</li>)}
      </ul>
    </section>
  );
}

type ReportRenderer = "web" | NativePreviewRenderer;

const sideNote = "text-xs text-muted-foreground [overflow-wrap:anywhere]";

/** The Widget page's renderer switch, without its "Show all": a report is too long to sit side by side. */
function RendererSwitch({ value, onChange, t }: { value: ReportRenderer; onChange: (value: ReportRenderer) => void; t: Translate }) {
  return (
    <SegmentedControl
      className="mb-3 @max-[380px]/report-preview:flex-wrap @max-[380px]/report-preview:justify-center @max-[380px]/report-preview:gap-1 @max-[380px]/report-preview:[&>button]:rounded-lg! @max-[380px]/report-preview:[&>button]:border!"
      label={t("Preview renderer", "预览渲染器")}
      value={value}
      onChange={onChange}
      segments={[
        { value: "web", label: "Web", icon: <Monitor size={14} aria-hidden="true" /> },
        { value: "compose", label: "Compose", icon: <Smartphone size={14} aria-hidden="true" /> },
        { value: "swiftui", label: "SwiftUI", icon: <Smartphone size={14} aria-hidden="true" /> },
      ]}
    />
  );
}

/** What the main area shows: a document and the renderer's reading of its body. */
type ShownReport = { key: string; document: ReportDocument; surface: A2uiSurfaceState };

/** Sits where the next section will appear. */
function DraftMore({ t, uiLang }: { t: Translate; uiLang: string }) {
  return (
    <p className="report-draft-more mt-7 rounded-md border border-dashed border-input bg-page px-3.5 py-3 text-sm leading-normal text-ink-soft" lang={uiLang}>
      <strong>{t("Unfinished.", "未完成。")}</strong>{" "}
      {t(
        "More sections may still be written. The sections above are not checked as a whole yet; the report replaces this draft once it is finished and checked.",
        "后面可能还有章节在写。上面的章节还没有整体检查；写完并通过检查后，完整报告会替换这份草稿。",
      )}
    </p>
  );
}

function ReportArticle({ report, t, uiLang, draft, renderer, swiftui, pack }: {
  report: ShownReport; t: Translate; uiLang: string; draft: RunProgress | null; renderer: ReportRenderer; swiftui: SwiftuiPreviewAccess; pack?: string;
}) {
  const surface = useRef<A2uiSurfaceHandle>(null);
  const [locateMissed, setLocateMissed] = useState(false);
  const doc = report.document;
  const materialNote = materialNoteText(doc, t);
  const language = typeof report.surface.rendererHints.language === "string" ? report.surface.rendererHints.language : undefined;
  const locate = (componentId: string) => {
    // A native preview is one image with no sections to scroll to; the entries do nothing there.
    if (renderer !== "web") return;
    const found = surface.current?.locateComponent(componentId, { behavior: prefersReducedMotion() ? "auto" : "smooth" }) ?? false;
    setLocateMissed(!found);
  };
  return (
    // The room after the last section lets the contents list bring even the last heading to the
    // top of the window; without it the page ends first and the heading stays low.
    <article className={cn(reportColumn, "transition-opacity duration-120 group-aria-busy/main:opacity-60 after:block after:h-[max(0px,calc(100dvh-120px))] motion-reduce:transition-none print:after:hidden")} lang={language} aria-labelledby="report-title" data-draft={draft ? "true" : undefined}>
      {/* The report stays a light document on a dark page: its body is a light-only preview. */}
      <div className="light-sheet">
        <header className="report-header">
          {/* Heard before the title; takes no room, so nothing moves when the draft is replaced. */}
          {draft ? (
            <p className="sr-only" lang={uiLang}>
              {t(`Unfinished draft: ${sectionsWritten(draft.sections, t)} so far.`, `未完成的草稿：${sectionsWritten(draft.sections, t)}。`)}
            </p>
          ) : null}
          <h1 id="report-title" className="text-[clamp(26px,4vw,36px)] leading-[1.15] font-semibold [overflow-wrap:anywhere] @max-[420px]/report-preview:text-[26px]">{doc.title}</h1>
          {materialNote ? <p className="report-material-note mt-2 text-xs text-muted-foreground" lang={uiLang}>{materialNote}</p> : null}
          <ReportIssues issues={doc.issues} t={t} uiLang={uiLang} lang={language} />
        </header>
        <ReportContents document={doc} t={t} onLocate={locate} draft={draft} uiLang={uiLang} />
        {locateMissed && renderer === "web" ? (
          <p className="report-locate-missed mb-4 text-sm text-error" role="status" lang={uiLang}>
            {t("That section is not in the report on screen.", "当前显示的报告里找不到这一节。")}
          </p>
        ) : null}
        {renderer === "web" ? (
          <div className="report-body">
            <IsolatedPreview sheets={reportSurfaceSheets()}><A2uiSurface ref={surface} state={report.surface} layout="flow" mode="light" pack={pack} /></IsolatedPreview>
          </div>
        ) : renderer === "swiftui" && swiftui !== "preview" ? (
          // Not offered to this reader or not here: say so instead of asking a service that cannot draw it.
          swiftui ? <SwiftuiUnavailable /> : null
        ) : (
          // Compose compares three reference widths; SwiftUI keeps its single 402 pt screen.
          // Every page request subtracts the same 16 dp / pt margin on both sides.
          <div className={cn("report-native mx-auto bg-white ring-1 ring-border", renderer === "swiftui" ? "w-[min(100%,402px)] p-4" : "w-full p-3")} data-renderer={renderer}>
            <NativePreview key={renderer} renderer={renderer} surface={doc.body as unknown as Record<string, unknown>} layout="page" />
          </div>
        )}
        {draft ? <DraftMore t={t} uiLang={uiLang} /> : null}
      </div>
    </article>
  );
}

function FailureNotice({ failure, t, onRetry, stillShowing }: {
  failure: ReportLoadFailure; t: Translate; onRetry: () => void; stillShowing: string | null;
}) {
  return (
    <div className={cn(reportColumn, failureNotice)} role="alert">
      <p><strong>{t("The report did not open.", "报告没有打开。")}</strong> {failureSummary(failure, t)}</p>
      {failure.kind === "invalid" ? (
        <ul>{failure.problems.map((problem, index) => <li key={index}>{problemText(problem, t)}</li>)}</ul>
      ) : null}
      {stillShowing ? <p>{t(`The report below is still the last one that opened: “${stillShowing}”.`, `下面显示的仍是上一次成功打开的“${stillShowing}”。`)}</p> : null}
      {failure.kind === "list_unreachable" || failure.kind === "list_invalid" ? (
        <Button className={failureButton} onClick={onRetry}>
          <RotateCw aria-hidden="true" />
          {t("Try again", "重试")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The strip above the report, the Widget page's (`RunFacts`): where the material came from, how
 * long the run took and which model wrote the report, for the report on screen. A report being
 * written shows its run; one generated on this page the time the browser saw; one reopened from
 * history no time, since the record keeps none; a saved preset the time recorded when it was made.
 * The service reports no split between finding the material and writing the report, so the time
 * is always the whole run.
 */
function reportFacts({ draft, generated, reportedModel, preset, run, t }: {
  draft: DraftReport | null; generated: GeneratedReport | null;
  /** The model Cloud reports in the generated report's usage, once that has arrived. */
  reportedModel: string | null;
  preset: OpenPreset | null; run: RunState; t: Translate;
}): RunFact[] | null {
  const observed = t("Observed total", "观测总计");
  const browser = t("Browser to final event", "从浏览器请求到最终事件");
  const model = t("Model", "模型");
  const input = (document: ReportDocument, request: Record<string, unknown>): RunFact => {
    const { value, note } = materialSourceText(materialSource(document, request), t);
    return { label: t("Input", "输入"), value, note };
  };
  if (draft) {
    return [
      input(draft.document, draft.request),
      { label: observed, value: t("Running", "运行中"), note: browser },
      { label: model, value: runModelText(null, null, t, run.status === "running" ? run.serviceIdentity ?? null : null), note: t("In progress", "进行中"), status: true },
    ];
  }
  if (generated) {
    return [
      input(generated.document, generated.request),
      generated.observedMs === null
        ? { label: observed, value: "—", note: t("History records keep no timing", "历史记录不保存耗时") }
        : { label: observed, value: `${generated.observedMs} ms`, note: browser },
      { label: model, value: runModelText(generated.run, generated.model, t, generated.serviceIdentity, reportedModel), note: t("Complete", "已完成"), status: true },
    ];
  }
  if (preset) {
    const { entry } = preset;
    const writer = entry.provenance === "model"
      ? entry.model ?? preset.run?.model ?? t("Model unknown", "模型未知")
      : entry.provenance === "offline" ? t("Engine (offline)", "离线引擎") : t("No model", "未调用模型");
    return [
      input(preset.document, preset.scenario.request),
      entry.provenance === "hand_authored"
        ? { label: t("Run total", "运行总计"), value: "—", note: t("Written by hand", "人工编写") }
        : { label: t("Run total", "运行总计"), value: entry.timing.totalMs === null ? "—" : `${entry.timing.totalMs} ms`, note: t("Recorded when the preset was made", "制作预设时记录") },
      { label: model, value: writer, note: t("Saved result", "已保存的结果"), status: true },
    ];
  }
  return null;
}

const provenanceText = (method: ReportDocument["provenance"]["method"], t: Translate) => ({
  hand_authored: t("Body written by hand and compiled without a model.", "正文由人工编写，编译时没有调用模型。"),
  offline_compile: t("Body written by the offline engine; no model was called.", "正文由离线引擎生成，没有调用模型。"),
  model: t("Body written by a model.", "正文由模型生成。"),
})[method];

export function ReportPlaygroundApp() {
  const t = useUiText();
  const uiLanguage = useInterfaceLanguage();
  const uiLang = uiLanguage === "zh" ? "zh-Hans" : "en";
  const locale = uiLanguage === "zh" ? "zh-CN" : "en-GB";
  const { state, selectedId, selectedScenario, current, failure, opening, select, clear, retry } = useReportPresets(uiLanguage);
  // A generated or reopened report on screen; null shows the open preset, or the empty start
  // when none is open.
  const [shownGenerated, setShownGenerated] = useState<GeneratedReport | null>(null);
  const [readerPicks, setReaderPicks] = useState(0);
  // Moves on with every report the reader picks, so a history record that arrives late does not
  // replace a later pick.
  const pickTicket = useRef(0);
  // Stays as picked while the reader opens other reports.
  const [renderer, setRenderer] = useState<ReportRenderer>("web");
  const swiftuiAccess = useSwiftuiPreviewAccess();
  const [previewPack, setPreviewPack] = useState("");
  const { libraryTab, setLibraryTab } = useLibraryTab("report");
  const [search, setSearch] = useState("");
  const scenarios = state.status === "ready" ? state.catalog.scenarios : [];
  // The switcher and ← / → follow the list as the reader sees it: in page order, then filtered.
  const listed = orderReportPresets(filterReportPresets(scenarios, search));
  const presetIndex = listed.findIndex((scenario) => scenario.id === selectedId);
  const savedKey = current ? current.entry.id : null;
  const showGenerated = useCallback((report: GeneratedReport) => {
    const url = new URL(window.location.href);
    url.searchParams.delete("report");
    window.history.replaceState(window.history.state, "", url);
    setShownGenerated(report);
  }, []);
  const presetInput = useMemo<PresetInput | null>(
    () => (selectedScenario ? {
      id: selectedScenario.id,
      title: selectedScenario.title,
      question: typeof selectedScenario.request.question === "string" ? selectedScenario.request.question : "",
      request: selectedScenario.request,
    } : null),
    [selectedScenario],
  );
  const generation = useReportGeneration({
    preset: presetInput,
    listSettled: state.status !== "loading",
    // A report written from a typed question is in the interface's language.
    locale: uiLanguage === "zh" ? "zh-CN" : "en",
    readerPicks,
    show: showGenerated,
  });
  const history = generation.history;
  // The running report's finished sections take the report's place until the reader opens
  // another report; the checked report then replaces them under the same key.
  const draft = generation.draft && generation.draft.picks === readerPicks ? generation.draft : null;
  const generatedShown = !draft ? shownGenerated : null;
  // The model Cloud reports in the shown report's usage, saved with a history record or read once
  // the run has finished; until it arrives the report names the model the run was started with.
  const reportedModel = useRunUsage("report", generatedShown?.serviceRunId ?? null, generatedShown?.usage)?.model ?? null;
  const shown: ShownReport | null = draft
    ? { key: draft.key, document: draft.document, surface: draft.surface }
    : generatedShown
      ? { key: generatedShown.key, document: generatedShown.document, surface: generatedShown.surface }
      : current && savedKey ? { key: savedKey, document: current.document, surface: current.surface } : null;

  // Options: closed until asked for. Wide: a column on the right; narrow: a bottom sheet, and
  // the rail is in the workspace menu.
  const options = useOptionsPanel();
  const [optionsTab, setOptionsTab] = useState<"run" | "request">("run");
  const [shellElement, setShellElement] = useState<HTMLDivElement | null>(null);
  const { setMenuOpen } = useWorkspaceChrome();
  const [focusBox, setFocusBox] = useState(0);
  const railRef = useRef<HTMLElement>(null);

  // Show the top of a newly opened report; resizing never scrolls.
  const shownReport = shown?.key ?? null;
  const firstReport = useRef(true);
  useEffect(() => {
    if (!shownReport) return;
    if (firstReport.current) { firstReport.current = false; return; }
    window.scrollTo({ top: 0 });
  }, [shownReport]);

  // Opening the menu puts focus on the open preset (or run), else on the rail's first control.
  const railFocus = () => {
    const rail = railRef.current;
    return rail?.querySelector<HTMLElement>(".chat-scenario[aria-pressed='true'], .chat-history-entry[aria-pressed='true']") ?? rail?.querySelector<HTMLElement>("button, input, select") ?? null;
  };

  const { resetQuestion } = generation;
  const openPreset = useCallback((id: string) => {
    pickTicket.current += 1;
    setShownGenerated(null);
    setReaderPicks((count) => count + 1);
    // Another preset empties the box: the panel shows its question, and Generate reruns it.
    if (id !== selectedId) resetQuestion();
    select(id);
  }, [select, selectedId, resetQuestion]);
  const openHistory = async (id: string) => {
    const ticket = ++pickTicket.current;
    setMenuOpen(false);
    const report = await history.open(id);
    if (!report || ticket !== pickTicket.current) return;
    showGenerated(report);
    setReaderPicks((count) => count + 1);
  };
  const removeHistory = async (id?: string) => {
    const shownRun = shownGenerated?.serviceRunId ?? null;
    // A deleted report leaves the screen too; the open preset, or the empty start, comes back.
    if (await history.remove(id) && shownRun && (id === undefined || id === shownRun)) setShownGenerated(null);
  };
  const stepPreset = useCallback((direction: -1 | 1) => {
    const next = presetIndex >= 0 ? listed[presetIndex + direction] : undefined;
    if (next) openPreset(next.id);
  }, [listed, presetIndex, openPreset]);
  usePresetArrowKeys(libraryTab === "presets" && Boolean(selectedScenario), stepPreset, ".options-panel, .report-toc");

  /**
   * New report: back to the empty start the page opens on, with focus in an empty question box.
   * Like opening another report, it counts as a pick: a run that is going goes on, and its report
   * goes to History instead of the screen.
   */
  const newReport = () => {
    pickTicket.current += 1;
    setShownGenerated(null);
    setReaderPicks((count) => count + 1);
    clear();
    resetQuestion();
    if (generation.mode !== "question") generation.setMode("question", { keepRun: true });
    setMenuOpen(false);
    setFocusBox((count) => count + 1);
  };
  /** Run settings: the box takes a question or a pasted request. As with Edit a copy, the sheet closes first and focus goes to the box. */
  const setInputMode = (mode: "question" | "paste") => {
    if (mode !== generation.mode) generation.setMode(mode);
    if (options.narrow) options.close(false);
    setFocusBox((count) => count + 1);
  };
  /** Puts a request in the paste box. On a narrow window the sheet is modal, so it closes first; focus goes to the box. */
  const editCopy = (request: Record<string, unknown>, source: RequestSource) => {
    generation.editCopy(request, source);
    if (options.narrow) options.close(false);
    setFocusBox((count) => count + 1);
  };

  // A preset that failed to open is not what the reader sees once a generated one is shown.
  const shownFailure = state.status === "failed" ? state.failure : generatedShown || draft ? null : failure;
  const loading = state.status === "loading";
  const status = loading
    ? t("Reading the preset list…", "正在读取预设列表…")
    : draft
      ? t("The report on screen is still being written and is not checked yet.", "屏幕上的报告还在写，也还没有通过检查。")
      : shownFailure
        ? t("Could not open the report. The reason is shown above the report area.", "报告没有打开，原因显示在报告区顶部。")
        : generatedShown
          ? t(
            `Generated at ${formatClock(generatedShown.finishedAt, locale)} with ${runModelText(generatedShown.run, generatedShown.model, t, generatedShown.serviceIdentity, reportedModel)}.`,
            `${formatClock(generatedShown.finishedAt, locale)} 用 ${runModelText(generatedShown.run, generatedShown.model, t, generatedShown.serviceIdentity, reportedModel)} 生成。`,
          )
          : current
            ? t("Saved result of this preset; opening it did not start generation.", "这是该预设保存好的结果；打开它没有启动生成。")
            : state.status === "ready" && scenarios.length === 0
              ? t("There are no presets yet.", "还没有预设。")
              : "";
  const run = generation.run;
  // Existing saved presets can still carry an old private run summary. New formal results
  // expose only public correlation IDs and use the diagnostics view for private details.
  const runDetails = !draft && !generatedShown && current?.run && !shownFailure
    ? current.run
    : null;
  // The notice goes away; put focus on Generate (or on the folded composer, which unfolds).
  const dismissNotice = () => {
    generation.dismissNotice();
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(".report-generate-button, .report-composer-folded")?.focus({ preventScroll: true });
    });
  };
  const showingSaved = Boolean(current && current.scenario.id === selectedId && !generatedShown && !draft && !shownFailure);
  // What a Host would put in its chat bubble for the report on screen; a draft's is provisional.
  const chatAnswer = loading || shownFailure || !shown ? null
    : draft ? draft.answer
      : generatedShown ? generatedShown.answer
        : current && savedKey === shown.key ? current.answer : null;
  const answerLang = shown && typeof shown.surface.rendererHints.language === "string" ? shown.surface.rendererHints.language : undefined;
  const presetLang = (scenario: { request: Record<string, unknown> }) => typeof scenario.request.locale === "string" ? scenario.request.locale : undefined;
  // The Request tab shows the request of the report on screen: what the running or
  // generated report was written from, or the open preset's own.
  const shownRequest: { key: string; request: Record<string, unknown>; source: RequestSource } | null = draft
    ? { key: draft.key, request: draft.request, source: draft.source }
    : generatedShown
      ? { key: generatedShown.key, request: generatedShown.request, source: generatedShown.source }
      : selectedScenario
        ? { key: selectedScenario.id, request: selectedScenario.request, source: { kind: "preset", id: selectedScenario.id, title: selectedScenario.title } }
        : null;
  const requestOrigin = shownRequest === null
    ? t("No preset is open.", "没有打开的预设。")
    : shownRequest.source.kind === "preset"
      ? shownRequest.source.title
      : shownRequest.source.kind === "question"
        ? t("Sent from your question on this page.", "由你在本页输入的问题生成。")
        : shownRequest.source.kind === "history"
          ? t("The request saved with this history record.", "这条历史记录保存的请求。")
          : t("Pasted on this page.", "本页粘贴的请求。");

  // Options, Run tab: what the next run is sent with, then how the report on screen was made and what it cost.
  const runTab = (
    <>
      <ReportRunSettings generation={generation} t={t} onInputMode={setInputMode} />
      {["running", "failed", "cancelled"].includes(run.status)
        ? <RunDiagnosticsButton runId={generation.diagnosticRunId} label={t("Current Report run", "本次 Report 运行")} /> : null}
      {shown ? <PreviewTheme value={previewPack} onChange={setPreviewPack} /> : null}
      {/* The empty start has no report to describe. */}
      <section className={cn(sideSection, !shown && !status && "hidden")} aria-labelledby="report-on-screen">
        <h3 id="report-on-screen" className={sideHeading}>{t("Report on screen", "屏幕上的报告")}</h3>
        <p className={cn(sideNote, "empty:hidden")} role="status" aria-live="polite">{status}</p>
        {shown && !draft && !loading && !shownFailure ? (
          <p className={sideNote}>{provenanceText(shown.document.provenance.method, t)}</p>
        ) : null}
        {chatAnswer ? <ReportChatAnswer answer={chatAnswer} lang={answerLang} provisional={Boolean(draft)} t={t} /> : null}
        {showingSaved && current ? <PresetProvenance entry={current.entry} run={current.run} t={t} locale={locale} /> : null}
      </section>
      {generatedShown ? (
        <OptionsFacts label={t("Run IDs", "运行 ID")} rows={[
          [t("Request ID", "请求 ID"), generatedShown.serviceRequestId],
          [t("Run ID", "运行 ID"), generatedShown.serviceRunId],
        ]} />
      ) : null}
      <ServiceUsage product="report" runId={generatedShown?.serviceRunId ?? null} usage={generatedShown?.usage} />
      {runDetails ? <ReportRunDetails key={runDetails.runId ?? "run"} run={runDetails} model={null} ended={null} t={t} /> : null}
      {generatedShown ? <RunDiagnosticsButton runId={generatedShown.serviceRunId} label="Report" /> : null}
    </>
  );
  // Options, Request tab: the request the report on screen was written from.
  const requestTab = (
    <>
      <p className={sideNote} lang={shownRequest?.source.kind === "preset" ? presetLang(shownRequest) : uiLang}>{requestOrigin}</p>
      {shownRequest ? (
        <RequestSummaryView
          key={shownRequest.key}
          request={shownRequest.request}
          json={requestText(shownRequest.request, shownRequest.source)}
          t={t}
          locale={locale}
          onEditCopy={() => editCopy(shownRequest.request, shownRequest.source)}
        />
      ) : null}
    </>
  );
  const optionsColumn = options.open && !options.narrow;
  const facts = shown && !loading && !shownFailure
    ? reportFacts({ draft, generated: generatedShown, reportedModel, preset: current && savedKey === shown.key ? current : null, run, t })
    : null;

  return (
    // The report is one continuous document, so the page scrolls, not a box. Wide: the rail, the
    // report and Options (while open) side by side; narrow: the report alone.
    <div
      ref={setShellElement}
      // The page scrolls, so a jump to a section leaves room at the top of the window (the
      // workspace shell sets it on a narrow window, under its top bar).
      className={cn("grid min-h-workspace grid-cols-1 wide:[html:has(&)]:scroll-pt-6 print:block print:min-h-0", optionsColumn
        ? "wide:grid-cols-[260px_minmax(0,1fr)_344px]"
        : "wide:grid-cols-[260px_minmax(0,1fr)]")}
    >
      <WorkspaceRail
        label={t("Preset and history library", "预设与历史库")}
        menuLabel={t("Presets and history", "预设与历史")}
        // Wide: a column that stays in view while the page scrolls; it never acts as the browser's
        // scroll anchor, so resizing keeps the reader's place in the report.
        className="report-rail flex min-h-0 min-w-0 flex-col border-r border-border bg-rail [overflow-anchor:none] wide:sticky wide:top-0 wide:h-dvh wide:self-start wide:overflow-hidden"
        railRef={railRef}
        initialFocus={railFocus}
      >
        <PlaygroundNavigation current="report" />
        <LibraryRailHead
          newLabel={t("New report", "新建报告")}
          onNew={newReport}
          tab={libraryTab}
          onTabChange={setLibraryTab}
        />
        {libraryTab === "presets" ? (
          <>
            <LibrarySearch total={scenarios.length} value={search} onChange={setSearch} />
            <nav className="report-preset-list min-h-0 flex-1 overflow-auto px-2 pb-4 scrollbar-thin scrollbar-thumb-input" aria-label={t("Report presets", "报告预设")}>
              {listed.length ? (
                <ul>
                  {listed.map((scenario) => (
                    <li key={scenario.id}>
                      <PresetEntry
                        wrap
                        title={scenario.title}
                        lang={presetLang(scenario)}
                        active={!generatedShown && !draft && scenario.id === selectedId}
                        onSelect={() => {
                          openPreset(scenario.id);
                          // On a narrow window the menu covers the report; get it out of the way.
                          setMenuOpen(false);
                        }}
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
              {state.status === "ready" && scenarios.length > 0 && listed.length === 0 ? (
                <p className="px-2.5 py-4 text-xs text-muted-foreground [overflow-wrap:anywhere]" role="status">{t(`No preset matches “${search.trim()}”.`, `没有符合“${search.trim()}”的预设。`)}</p>
              ) : null}
            </nav>
          </>
        ) : (
          <HistoryLibrary history={history} selected={generatedShown?.serviceRunId ?? null}
            open={(id) => { void openHistory(id); }} remove={(id) => { void removeHistory(id); }} />
        )}
      </WorkspaceRail>

      {/* On paper: the report alone, in normal page flow, so it can go on over several pages. */}
      <main className="report-main group/main @container/report-preview relative flex min-w-0 flex-col px-(--report-main-pad) pt-2 [--report-main-pad:clamp(16px,3vw,48px)] narrow:[--report-main-pad:16px] print:block print:p-0 print:[&>:not(article)]:hidden" aria-busy={loading}>
        <HistoryFeedback notice={history.notice} retry={() => { void history.retry(); }} />
        <div className={cn(reportColumn, "mb-4 flex min-h-[52px] items-center gap-2")}>
          {libraryTab === "presets" && selectedScenario ? (
            <PresetSwitcher
              className="min-w-0 flex-1 justify-center"
              title={selectedScenario.title}
              lang={presetLang(selectedScenario)}
              canPrevious={presetIndex > 0}
              canNext={presetIndex >= 0 && presetIndex < listed.length - 1}
              onStep={stepPreset}
            />
          ) : null}
        </div>
        {/* One polite status for the whole run: it changes when a section is finished, not per token. */}
        {/* While the new report is on screen, its own notes show progress; the status stays for
            screen readers only, so nothing above the report changes size when it finishes. */}
        <p className={cn("report-generating", draft ? "sr-only" : cn(reportColumn, "mb-5 border-l-3 border-foreground bg-muted px-3.5 py-2.5 text-sm leading-normal text-ink-soft empty:hidden"))} role="status" aria-live="polite" lang={uiLang} data-draft={draft ? "true" : undefined}>
          {run.status !== "running" ? "" : draft && run.progress
            ? t(
              `A new report is being written: ${sectionsWritten(run.progress.sections, t)} so far. The earlier report is still in the list.`,
              `正在生成新报告：${sectionsWritten(run.progress.sections, t)}。之前的报告仍在左侧列表里。`,
            )
            : run.progress
              ? t(
                `A new report is being written in the background: ${sectionsWritten(run.progress.sections, t)} so far.`,
                `新报告正在后台生成：${sectionsWritten(run.progress.sections, t)}。`,
              )
              : shown
                ? t("A new report is being generated. Until its first section is written, this is still the earlier report.", "正在生成新报告。第一节写完之前，这里仍是之前的报告。")
                : t("A new report is being generated.", "正在生成新报告。")}
        </p>
        {run.status === "failed" && !(run.failure.kind === "input_invalid" && run.failure.pasted) && run.failure.kind !== "question_empty" ? (
          <GenerateFailureNotice failure={run.failure} model={run.model} progress={run.progress} t={t} onDismiss={dismissNotice} reportShown={Boolean(shown)} />
        ) : null}
        {shownFailure ? (
          <FailureNotice
            failure={shownFailure}
            t={t}
            onRetry={retry}
            stillShowing={current ? current.document.title : null}
          />
        ) : null}
        {facts ? <RunFacts facts={facts} className={cn(reportColumn, "mb-3 phone:mb-3")} /> : null}
        {shown ? <RendererSwitch value={renderer} onChange={setRenderer} t={t} /> : null}
        {shown ? (
          <ReportArticle key={shown.key} report={shown} t={t} uiLang={uiLang} draft={draft ? draft.progress : null} renderer={renderer} swiftui={swiftuiAccess} pack={previewPack || undefined} />
        ) : shownFailure ? null : opening ? (
          <p className={cn(reportColumn, "text-base text-muted-foreground")} lang={uiLang}>{status}</p>
        ) : (
          // Nothing open: the first question is the next step; presets and history are in the rail.
          <EmptyStart className="flex-1 pb-6" title={t("What should the report answer?", "想让报告回答什么问题？")} />
        )}
        <ReportComposer generation={generation} t={t} uiLang={uiLang} focusBox={focusBox} options={options} reportShown={Boolean(shown)} onOpenSettings={() => { setOptionsTab("run"); options.openPanel(); }} />
      </main>

      {/* Wide: a column that stays in view while the page scrolls, like the rail. */}
      <OptionsPanel
        options={options}
        container={shellElement}
        className="wide:sticky wide:top-0 wide:h-dvh wide:self-start"
        tab={optionsTab}
        onTabChange={setOptionsTab}
        tabs={[
          { value: "run", label: t("Run", "运行"), content: runTab },
          { value: "request", label: t("Request", "请求"), content: requestTab },
        ]}
      />
    </div>
  );
}
