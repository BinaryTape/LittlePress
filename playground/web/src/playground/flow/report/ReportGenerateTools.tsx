import type { ProviderEntry } from "@littlepress/playground-contracts/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ComposerModel, ModelCatalogProblem, modelCatalogProblem, modelChoiceProblem } from "../../ServiceModelPicker";
import { Composer, ComposerExample, composerBox, composerText, exampleShown, putExample, takesExample } from "../../Composer";
import { SegmentedControl } from "../../../shared/SegmentedControl";
import type { OptionsPanelState } from "../options/OptionsPanel";
import { RunSettings, SettingField } from "../options/RunSettings";
import { providerDisplayLabel } from "../../playgroundApi";
import { failureStepText, generateFailureText, requestProblemText } from "./generateText.ts";
import { failureStep, type GenerateFailure, type RunSummary } from "./reportRunDisplay.ts";
import type { RequestProblem } from "./reportRequest.ts";
import { Fact, factList, panelDetails, rawBlock } from "./ReportRequestSummary.tsx";
import { type RunProgress, type useReportGeneration } from "./useReportGeneration.ts";
import type { ServiceRunIdentity } from "../serviceModels.ts";

type Translate = (english: string, chinese: string) => string;
type Generation = ReturnType<typeof useReportGeneration>;

export function modelText(model: ProviderEntry, t: Translate) {
  return model.model ?? providerDisplayLabel(model, t);
}

/**
 * The model a run really used: the one Cloud reports in the finished run's usage (`reported`),
 * as on the Widget page. Without it, the model its record names, then the model the run was
 * started with (for the deployment default only what the loaded catalog said), then the picked entry.
 */
export function runModelText(run: RunSummary | null, picked: ProviderEntry | null, t: Translate, serviceIdentity: ServiceRunIdentity | null = null, reported: string | null = null) {
  if (run?.method === "offline_compile") return t("Engine (offline)", "离线引擎");
  if (reported) return reported;
  if (run?.model) return run.model;
  if (serviceIdentity?.engine === "offline") return t("Engine (offline)", "离线引擎");
  if (serviceIdentity?.modelId) return serviceIdentity.modelId;
  if (serviceIdentity?.engine === "live") return t("Deployment default", "部署默认");
  return picked ? modelText(picked, t) : t("Model unknown", "模型未知");
}

function useElapsedSeconds(startedAt: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? 0 : Math.max(0, Math.floor((now - startedAt) / 1000));
}

/**
 * The status line above the composer: which step a run is in, or how the last one ended.
 * `reportShown`: a report is on screen (not the empty start), so a stopped run can say it is back.
 */
function runStatusText(generation: Generation, t: Translate, reportShown: boolean): string {
  const { run } = generation;
  switch (run.status) {
    case "idle":
      return "";
    case "running": {
      const serviceName = run.serviceIdentity?.engine === "offline"
        ? t("the offline engine", "离线引擎")
        : run.serviceIdentity?.modelId ?? t("the deployment default", "部署默认模型");
      const name = run.model === null
        ? serviceName
        : run.model.kind === "offline" ? t("the offline engine", "离线引擎") : modelText(run.model, t);
      return run.step === "input"
        ? t("Reading the provided request.", "正在读取提供的请求。")
        : t(
          `The generation service is writing and checking the report with ${name}.`,
          `生成服务正在用${name}编写并检查报告。`,
        );
    }
    case "failed":
      if (run.failure.kind === "question_empty") return t("Not sent: type a question first.", "没有发送：请先输入一个问题。");
      return run.failure.kind === "input_invalid" && run.failure.pasted
        ? t("Not sent: fix the problems listed under the input.", "没有发送：请先改正输入框下面列出的问题。")
        : reportShown
          ? t("The new report was not generated. The reason is shown above the report.", "新报告没有生成，原因显示在报告上方。")
          : t("The new report was not generated. The reason is shown at the top of the page.", "新报告没有生成，原因显示在页面上方。");
    case "cancelled": {
      const written = run.progress?.sections ?? 0;
      const stopped = !reportShown
        ? run.progress
          ? t(
            `Stopped after ${written} ${written === 1 ? "section was" : "sections were"} written. The unfinished report was not kept.`,
            `在写完 ${written} 节时停止。未完成的报告没有保留。`,
          )
          : t("Stopped.", "已停止。")
        : run.progress
          ? t(
            `Stopped after ${written} ${written === 1 ? "section was" : "sections were"} written. The unfinished report was not kept; the earlier report is back on screen.`,
            `在写完 ${written} 节时停止。未完成的报告没有保留，屏幕上换回了之前的报告。`,
          )
          : t("Stopped. The report on screen has not changed.", "已停止，屏幕上的报告没有变化。");
      // The status line is one line (decided 2026-10-24) and cuts off what does not fit, so when a
      // paid call may still be billed that comes first and the rest is left out.
      return run.mayBill
        ? t("Stopped. A call already sent may still be billed.", "已停止。已发出的调用可能仍会计费。")
        : stopped;
    }
    case "dropped":
      return t("The input changed, so the run for the previous input was stopped and its result will not be shown.", "输入改了，上一个输入的生成已停止，它的结果不会显示。");
    case "done":
      return run.shown
        ? t("Done. The new report is on screen and listed under History.", "完成。新报告已显示，也列在“历史”里。")
        : t("Done. You opened another report while this one was being made, so the new one is under History instead.", "完成。生成期间你打开了别的报告，所以新报告没有替换当前内容，放在“历史”里。");
  }
}

/**
 * "2 sections written" / "已写完 2 节". The service sends no total: a report has as many
 * sections as its content needs, so the count says only how many are done.
 */
export function sectionsWritten(sections: number, t: Translate): string {
  return t(`${sections} ${sections === 1 ? "section" : "sections"} written`, `已写完 ${sections} 节`);
}

/** How far a running report is, at the end of the status line; screen readers hear it from the report area. */
function progressText(generation: Generation, elapsed: number, t: Translate): string {
  const { run } = generation;
  if (run.status !== "running") return "";
  const seconds = t(`${elapsed} s`, `${elapsed} 秒`);
  return run.progress ? `${sectionsWritten(run.progress.sections, t)} · ${seconds}` : seconds;
}

/** A note under the paste box or in the run details. */
const hint = "px-4 text-xs leading-normal text-muted-foreground [overflow-wrap:anywhere]";

/** The page scrolled down past this many pixels folds the composer to one line. */
const foldAfter = 80;

/**
 * The composer at the bottom of the report area, the shared `Composer` with Generate in place
 * of Run: one box for a question (or, when the Run settings say so, a pasted `ReportRequest`),
 * the round Options button and the model at the start of the row and a round Generate button at
 * its end, which turns into Stop while a run is going. The switch to a pasted request is in
 * Options (`ReportRunSettings`). The line above the box names the step a
 * run is in, with its progress and time on the right, or how the last one ended; when a setting
 * keeps Generate unavailable, the line says why instead.
 *
 * Scrolling the page down folds it to one line that previews the box; a click or focus
 * unfolds it, and it stays unfolded until the page scrolls down again. It never folds while
 * a run is going, while the box has focus, or while Options is open.
 *
 * `focusBox` changes when another control asks for the box, for example New report or Edit
 * a copy; the box is unfolded first when it has to be. `reportShown` is false on the empty start.
 */
export function ReportComposer({ generation, t, uiLang, focusBox, options, reportShown, onOpenSettings }: {
  generation: Generation; t: Translate; uiLang: string; focusBox: number; reportShown: boolean;
  /** The page's Options panel; its button starts the row, as on the Chat Widget page. */
  options: OptionsPanelState;
  onOpenSettings: () => void;
}) {
  const { preset, mode, questionText, setQuestionText, rerunsPreset, needsQuestion, pasteText, setPasteText, pasteProblems, serviceModels, serviceModelId, setServiceModelId, canRunService, run, generate, cancel } = generation;
  const running = run.status === "running";
  const rootRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const ids = useId();
  // The model list is fixed in Options; a model choice in the model menu.
  const optionsProblem = modelCatalogProblem(serviceModels, t);
  const choiceProblem = modelChoiceProblem(serviceModels, serviceModelId, "report", t);
  const settingsProblem = optionsProblem ?? choiceProblem;
  const settingsNoteId = `${ids}-settings`;
  const elapsed = useElapsedSeconds(running ? run.startedAt : null);
  const status = runStatusText(generation, t, reportShown);
  const [folded, setFolded] = useState(false);
  // Set once the reader has unfolded it, so only that change is animated, not the first paint.
  const [unfolded, setUnfolded] = useState(false);
  const pendingFocus = useRef(false);
  // When the reader unfolded it; a scroll the browser makes right after is not the reader scrolling.
  const unfoldedAt = useRef(0);
  const runningRef = useRef(running);
  runningRef.current = running;

  useEffect(() => {
    let last = window.scrollY;
    let resizedAt = 0;
    // A resize can move the page to keep the reader's place; that is not the reader scrolling.
    const onResize = () => { resizedAt = Date.now(); };
    const onScroll = () => {
      const y = window.scrollY;
      const down = y > last;
      last = y;
      if (!down || y <= foldAfter || runningRef.current || Date.now() - resizedAt < 300 || Date.now() - unfoldedAt.current < 500) return;
      const root = rootRef.current;
      // Typing, or Options open: the reader is using it.
      if (root?.contains(document.activeElement) && document.activeElement !== document.body) return;
      if (root?.querySelector("[aria-expanded='true']")) return;
      setFolded(true);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
  }, []);
  // A run starting from the fold (Enter on it) shows the whole composer with Stop.
  useEffect(() => {
    if (running) setFolded(false);
  }, [running]);

  const unfold = () => {
    pendingFocus.current = true;
    unfoldedAt.current = Date.now();
    setUnfolded(true);
    setFolded(false);
  };
  useEffect(() => {
    if (focusBox === 0) return;
    pendingFocus.current = true;
    setFolded(false);
  }, [focusBox]);
  // Focus the box once it is on screen: after unfolding, or when another control asked for it.
  useEffect(() => {
    if (folded || !pendingFocus.current) return;
    pendingFocus.current = false;
    const frame = window.requestAnimationFrame(() => boxRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [folded, focusBox, mode]);

  const onGenerate = async () => {
    if (running || !canRunService) return;
    const outcome = await generate();
    if (outcome === "invalid_paste" || outcome === "empty_question") window.requestAnimationFrame(() => boxRef.current?.focus());
  };
  const questionEmpty = run.status === "failed" && run.failure.kind === "question_empty";
  // With no preset open, the box offers an example that needs no data of the user's (decided
  // 2026-10-26). With a preset open, an empty box already runs that preset again.
  const example = mode === "question" && !preset
    ? t("How has global solar capacity grown over the past decade, and which countries added the most?", "过去十年全球太阳能装机量是怎么增长的？哪些国家贡献最大？")
    : null;
  const showExample = example !== null && questionText === "" && !running;
  const placeholder = mode === "paste"
    ? '{"question": "…", "locale": "en", "answer": "…", "data": […]}'
    : example ?? t("Ask a question, or press Generate to run this preset again", "提一个问题，或直接点“生成”再跑一次这个预设");
  const text = mode === "paste" ? pasteText : questionText;
  const preview = text.trim() === "" ? placeholder : text.trim().split("\n")[0];

  // Folding is a shadcn/ui Collapsible (Base UI): the one-line preview is its trigger, the
  // whole composer its panel. Focus or a click on the preview unfolds it.
  return (
    // Sticks to the bottom of the window and fades the report out under it, fully hidden from the
    // status line down; it is the last thing in the report area, so at the end of the page it rests
    // below the last section and hides nothing.
    <div ref={rootRef} className="report-composer-dock pointer-events-none sticky bottom-0 z-20 mx-[calc(-1*var(--report-main-pad))] mt-auto grid min-w-0 grid-cols-[minmax(0,1fr)] justify-items-center bg-linear-to-b from-background/0 to-background to-[44px] px-(--report-main-pad) pt-11 pb-[calc(20px+env(safe-area-inset-bottom))] narrow:px-2">
    <Collapsible open={!folded} onOpenChange={(open) => { if (open) unfold(); }} className="contents">
    <Composer
      className="w-[min(820px,100%)]"
      folded={folded ? (
        <CollapsibleTrigger
          ref={options.foldedTriggerRef}
          className={cn(composerBox, "report-composer report-composer-folded pointer-events-auto relative flex min-h-11 w-full cursor-text items-center px-4 text-left text-base data-[empty=true]:text-muted-foreground")}
          data-empty={text.trim() === "" ? "true" : undefined}
          onFocus={unfold}
        >
          <span className="min-w-0 truncate" lang={text.trim() === "" ? uiLang : undefined}>{preview}</span>
        </CollapsibleTrigger>
      ) : null}
      box={(
        <CollapsibleContent
          render={<section />}
          className="report-composer data-[unfolded=true]:animate-in data-[unfolded=true]:fade-in-0 data-[unfolded=true]:slide-in-from-bottom-1.5 data-[unfolded=true]:duration-[140ms] motion-reduce:animate-none!"
          data-unfolded={unfolded ? "true" : undefined}
          aria-labelledby={`${ids}-title`}
        />
      )}
      options={options}
      optionsAttention={Boolean(optionsProblem)}
      onOpenSettings={onOpenSettings}
      model={(
        <ComposerModel
          state={serviceModels}
          value={serviceModelId}
          product="report"
          onChange={setServiceModelId}
          disabled={running}
          label={t("Report model", "Report 模型")}
          invalid={Boolean(choiceProblem)}
          describedBy={choiceProblem ? settingsNoteId : undefined}
        />
      )}
      running={running}
      onStop={cancel}
      send={{
        label: t("Generate", "生成"),
        title: mode === "paste"
          ? t("Generate a report (Cmd/Ctrl + Enter in the paste box)", "生成报告（在粘贴框里可按 Cmd/Ctrl + Enter）")
          : rerunsPreset
            ? t("Run this preset again (Enter in the question box)", "再跑一次这个预设（在问题框里按 Enter）")
            : t("Generate a report (Enter in the question box)", "生成报告（在问题框里按 Enter）"),
        onClick: () => void onGenerate(),
        // Stays focusable while it cannot run (aria-disabled), so a click can say why. With no
        // preset open, an empty box has nothing to send (this covers the preset list still being read).
        unavailable: needsQuestion || !canRunService,
        className: "report-generate-button",
      }}
      note={settingsProblem}
      noteId={settingsNoteId}
      status={status}
      statusClassName="report-generate-status"
      statusLang={uiLang}
      timer={running ? progressText(generation, elapsed, t) : null}
    >
      <h2 className="sr-only" id={`${ids}-title`}>{t("Generate a report", "生成报告")}</h2>
      {mode === "question" ? (
        <div className="grid min-w-0">
          <textarea
            className={cn(composerText, "col-start-1 row-start-1 read-only:text-muted-foreground", showExample && exampleShown)}
            id={`${ids}-question`}
            ref={boxRef}
            aria-label={t("Question", "问题")}
            value={questionText}
            readOnly={running}
            rows={2}
            enterKeyHint="send"
            placeholder={placeholder}
            aria-invalid={questionEmpty}
            onChange={(event) => setQuestionText(event.target.value)}
            onKeyDown={(event) => {
              if (showExample && example && takesExample(event, questionText)) {
                event.preventDefault();
                setQuestionText(example);
                return;
              }
              // Like the Widget composer: Enter sends, Shift + Enter makes a new line. An
              // input method (Chinese, Japanese) uses Enter to pick its candidate while the
              // text is still being composed; that Enter must not send the half-typed question.
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                void onGenerate();
              }
            }}
          />
          {showExample && example ? <ComposerExample text={example} onUse={() => putExample(boxRef, example, setQuestionText)} /> : null}
        </div>
      ) : (
        <div className="grid min-w-0">
          <textarea
            className={cn(composerText, "max-h-[32dvh] min-h-[116px] resize-y pb-1.5 font-mono text-xs leading-[1.45] read-only:text-muted-foreground aria-invalid:shadow-[inset_3px_0_0_var(--tone-error-ink)] narrow:text-base")}
            id={`${ids}-paste`}
            ref={boxRef}
            aria-label={t("ReportRequest JSON", "ReportRequest JSON")}
            value={pasteText}
            readOnly={running}
            spellCheck={false}
            rows={6}
            placeholder={placeholder}
            aria-invalid={pasteProblems.length > 0}
            aria-describedby={pasteProblems.length > 0 ? `${ids}-problems` : `${ids}-paste-hint`}
            onChange={(event) => setPasteText(event.target.value)}
            onKeyDown={(event) => {
              // A pasted request has many lines, so here Cmd/Ctrl + Enter sends.
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void onGenerate();
              }
            }}
          />
          {pasteProblems.length > 0 ? (
            <ul id={`${ids}-problems`} className="report-paste-problems max-h-[24dvh] list-disc overflow-y-auto pr-4 pl-[calc(16px+1.2em)] text-xs leading-normal text-error [overflow-wrap:anywhere]">
              {pasteProblems.slice(0, 12).map((problem, index) => <li key={index}>{requestProblemText(problem, t)}</li>)}
              {pasteProblems.length > 12 ? <li>{t(`${pasteProblems.length - 12} more problems are not listed.`, `还有 ${pasteProblems.length - 12} 个问题没有列出。`)}</li> : null}
            </ul>
          ) : (
            <div id={`${ids}-paste-hint`} className="grid gap-1">
              <p className={hint}>
                {t(
                  "Needs question and locale, and answer or data (or both). It is checked here before anything is sent.",
                  "需要 question 和 locale，以及 answer 或 data（也可以都有）。发送前会先在本页检查。",
                )}
              </p>
              <p className={hint}>{t(
                "The model chosen below replaces every top-level model in pasted JSON. The deployment default removes it. Nested model fields stay unchanged.",
                "下面选的模型会替换粘贴 JSON 中所有顶层 model；选部署默认模型会删除这些字段。嵌套的 model 字段不会改变。",
              )}</p>
            </div>
          )}
        </div>
      )}
    </Composer>
    </Collapsible>
    </div>
  );
}

/**
 * The Report page's Run settings, at the top of the Run tab: why the model list cannot be used
 * (when it cannot), and whether the composer's box takes a question or a
 * pasted `ReportRequest`. `onInputMode` lets the page switch the box and put focus in it (closing
 * the sheet first on a narrow window).
 */
export function ReportRunSettings({ generation, t, onInputMode }: {
  generation: Generation; t: Translate; onInputMode: (mode: "question" | "paste") => void;
}) {
  const { mode, serviceModels, loadModelsForService, run } = generation;
  const running = run.status === "running";
  return (
    <RunSettings>
      <ModelCatalogProblem state={serviceModels} onRetry={loadModelsForService} disabled={running} />
      <SettingField label={t("Input", "输入方式")}>
        <SegmentedControl
          look="fill"
          label={t("Input", "输入方式")}
          value={mode}
          onChange={onInputMode}
          segments={[
            { value: "question", label: t("Ask a question", "提一个问题") },
            { value: "paste", label: t("Paste a request", "粘贴请求") },
          ]}
        />
      </SettingField>
    </RunSettings>
  );
}

function formatSeconds(ms: number | null, t: Translate) {
  if (ms === null) return t("not recorded", "没有记录");
  return t(`${(ms / 1000).toFixed(1)} s`, `${(ms / 1000).toFixed(1)} 秒`);
}

/** Display the private run summary carried by an older saved preset. */
export function ReportRunDetails({ run, model, ended, t }: {
  run: RunSummary; model: ProviderEntry | null; ended: "failed" | null; t: Translate;
}) {
  const offline = run.method === "offline_compile";
  const title = t("Saved run details", "保存的运行详情");
  const summary = ended === "failed" ? t(`${title} (failed run)`, `${title}（失败的这次）`) : title;
  return (
    <details className={cn("report-run-details", panelDetails)}>
      <summary>{summary}</summary>
      <dl className={cn("mt-1 mb-2", factList, "text-foreground")}>
        <Fact label={t("Model", "模型")}>{offline ? t("Offline engine, no model called", "离线引擎，没有调用模型") : run.model ?? (model ? modelText(model, t) : "—")}</Fact>
        <Fact label={t("Provider", "模型服务商")}>{run.provider ?? "—"}</Fact>
        <Fact label={t("Time", "用时")}>{formatSeconds(run.totalMs, t)}</Fact>
        <Fact label={t("Tokens", "用量")}>{t(`${run.inputTokens ?? 0} in, ${run.outputTokens ?? 0} out`, `输入 ${run.inputTokens ?? 0}，输出 ${run.outputTokens ?? 0} 个 token`)}</Fact>
        {run.reasoningTokens !== null ? <Fact label={t("Reasoning (in output)", "其中思考")}>{t(`${run.reasoningTokens} tokens`, `${run.reasoningTokens} 个 token`)}</Fact> : null}
        <Fact label={t("Cost", "费用")}>{run.costUsd === null ? "—" : `US$${run.costUsd.toFixed(4)}`}</Fact>
        <Fact label={t("Repairs", "Repair 次数")}>{run.repairCount ?? 0}</Fact>
        {run.repairError ? <Fact wide label={t("Why it was repaired", "Repair 的原因")}><pre lang="en" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{run.repairError}</pre></Fact> : null}
        <Fact wide label={t("Prompt version", "Prompt 版本")}><code>{run.promptVersion ?? "—"}</code></Fact>
        <Fact wide label={t("Run ID", "运行 ID")}><code>{run.runId ?? "—"}</code></Fact>
      </dl>
      {run.calls.length === 0 ? (
        <p className="text-muted-foreground [overflow-wrap:anywhere]">{t("No model was called, so there is no raw output.", "没有调用模型，所以没有原始输出。")}</p>
      ) : run.calls.map((call, index) => (
        <div key={index} className="mt-2 grid gap-1">
          <p className="font-semibold text-ink-soft">{call.kind === "repair" ? t("Raw output of the repair call", "Repair 调用的原始输出") : t("Raw output of the first call", "第一次调用的原始输出")}
            {call.elapsedMs !== null ? ` (${formatSeconds(call.elapsedMs, t)})` : null}</p>
          <pre tabIndex={0} lang="en" className={cn("max-h-[320px]", rawBlock)}>{call.rawText || t("(empty)", "（空）")}</pre>
        </div>
      ))}
    </details>
  );
}

/**
 * The report column. Its width is the Report preview's width, so everything in the column
 * (notices, the report, the bar above it) uses this one value.
 */
export const reportColumn = "mx-auto w-full max-w-[760px]";
/** A notice above the report: the report did not open, or a new one was not generated. */
export const failureNotice = "mb-7 grid gap-2.5 rounded-lg border border-error-border bg-error-surface px-[18px] py-4 text-sm leading-relaxed [&_strong]:text-error [&_ul]:list-disc [&_ul]:pl-[1.2em] [&_ul]:[overflow-wrap:anywhere]";
export const failureButton = "h-auto min-h-11 w-fit gap-2 px-4";

/** Shown above the report when a run fails; the report under it (if any, `reportShown`) stays as it was. */
export function GenerateFailureNotice({ failure, model, progress, t, onDismiss, reportShown }: {
  failure: GenerateFailure; model: ProviderEntry | null; progress: RunProgress | null; t: Translate; onDismiss: () => void; reportShown: boolean;
}) {
  const step = failureStep(failure);
  const where = failureStepText(step, t);
  const reasons = failure.kind === "input_invalid"
    ? failure.problems.map((problem: RequestProblem) => requestProblemText(problem, t))
    : [];
  return (
    <div className={cn(reportColumn, failureNotice)} role="alert">
      <p><strong>{t("The new report was not generated.", "新报告没有生成。")}</strong> {t(`Stopped at: ${where}.`, `停在：${where}。`)}</p>
      <p>{generateFailureText(failure, t)}</p>
      {reasons.length > 0 ? <ul>{reasons.slice(0, 20).map((reason, index) => <li key={index}>{reason}</li>)}</ul> : null}
      <DroppedSections progress={progress} t={t} />
      <RunModelLine run={null} model={model} t={t} reportShown={reportShown} />
      <Button className={failureButton} onClick={onDismiss}>{t("Dismiss", "关闭提示")}</Button>
    </div>
  );
}

/** The sections a run had written before it ended without a report; they are not kept. */
function DroppedSections({ progress, t }: { progress: RunProgress | null; t: Translate }) {
  if (!progress) return null;
  const count = progress.sections;
  return (
    <p>{t(
      `${count} ${count === 1 ? "section had" : "sections had"} been written. An unfinished report is not kept, so ${count === 1 ? "it is" : "they are"} gone from the page.`,
      `当时已写完 ${count} 节。未完成的报告不会保留，这些章节已从页面上移除。`,
    )}</p>
  );
}

/** Which model the run used, that the report on screen (if any) is unchanged, and where the raw output is. */
function RunModelLine({ run, model, t, reportShown }: { run: RunSummary | null; model: ProviderEntry | null; t: Translate; reportShown: boolean }) {
  return (
    <p>{t(`Model: ${runModelText(run, model, t)}.`, `模型：${runModelText(run, model, t)}。`)}
      {reportShown ? t(" The report below has not changed.", "下面的报告没有变化。") : null}
      {run && run.calls.length > 0 ? t(" The model's raw output is under Saved run details on the Run tab of Options.", "模型的原始输出在“选项”的“运行”页里的“保存的运行详情”中。") : null}</p>
  );
}
