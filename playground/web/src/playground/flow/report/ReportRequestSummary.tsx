import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import type { RunSummary } from "./reportRunDisplay.ts";
import { formatSavedDay } from "./reportFormat.ts";
import type { ReportPresetEntry } from "./reportPresetCatalog.ts";
import { describeReportRequest, type DataSummary } from "./reportRequest.ts";

type Translate = (english: string, chinese: string) => string;

/** A heading inside a section of the Options panel. */
export const sideHeading = "mt-1.5 text-xs font-semibold text-muted-foreground first:mt-0";
/** A section of the Options panel. */
export const sideSection = "report-side-section grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5";
/** A list of facts (`<dl>` of `Fact`s) in the panel: small text, one fact per line. */
export const factList = "grid gap-1 text-xs leading-normal";
/** A folding block in the panel (request JSON, run details): its summary reads like a heading. */
export const panelDetails = "min-w-0 text-xs leading-normal [&>summary]:min-h-8 [&>summary]:cursor-pointer [&>summary]:py-1.5 [&>summary]:text-sm [&>summary]:font-semibold [&>summary]:text-foreground narrow:[&>summary]:min-h-11";
/** A scrolling block of raw text (JSON, model output). */
export const rawBlock = "overflow-auto rounded-md border border-border bg-background p-2 whitespace-pre-wrap [overflow-wrap:anywhere]";

/** One label and value in a fact list; `wide` puts a long value on its own line. */
export function Fact({ label, children, wide }: { label: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "grid" : "flex min-w-0 flex-wrap gap-x-1.5"}>
      <dt className="text-muted-foreground after:content-[':'] [&:lang(zh)]:after:content-['：']">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** Names shown before the rest of a long list is counted instead. */
const shownNames = 12;

/**
 * What `data` holds, in a few words: how it is shaped and how big it is (the characters of
 * JSON the service counts against its limit), then the names in it: the tools that
 * returned it, the usual shape, or else the object's top-level keys.
 */
function DataDescription({ data, hasAnswer, t, locale, labelledBy }: {
  data: DataSummary | null; hasAnswer: boolean; t: Translate; locale: string; labelledBy: string;
}) {
  if (!data) {
    return (
      <p className="report-side-data-size text-xs leading-normal">
        {hasAnswer ? t("None: the report is written from the Host agent's answer alone.", "没有：报告只根据 Host agent 的回答来写。") : t("None.", "没有。")}
      </p>
    );
  }
  const characters = new Intl.NumberFormat(locale).format(data.chars);
  const size = t(`${characters} characters of JSON`, `JSON 共 ${characters} 个字符`);
  const names = data.shape === "tools"
    ? data.tools.map((tool) => ({ name: tool.name, times: tool.calls }))
    : data.shape === "object" ? data.keys.map((key) => ({ name: key, times: 1 })) : [];
  const hidden = Math.max(0, names.length - shownNames);
  const calls = data.shape === "tools" ? data.tools.reduce((total, tool) => total + tool.calls, 0) : 0;
  const shape = data.shape === "tools"
    ? t(`${calls} tool ${calls === 1 ? "call" : "calls"}`, `${calls} 次工具调用`)
    : data.shape === "object"
      ? t(`An object with ${data.keys.length} ${data.keys.length === 1 ? "key" : "keys"}`, `一个对象，${data.keys.length} 个键`)
      : data.shape === "list"
        ? t(`A list of ${data.items} ${data.items === 1 ? "item" : "items"}`, `${data.items} 项的列表`)
        : t("One value", "一个值");
  return (
    <div className="grid gap-1 text-xs leading-normal">
      <p className="report-side-data-size">{shape} · {size}</p>
      {names.length ? (
        <ul className="report-side-data flex min-w-0 flex-wrap gap-x-2 gap-y-1" aria-labelledby={labelledBy}>
          {names.slice(0, shownNames).map(({ name, times }) => (
            <li key={name} className="min-w-0 [overflow-wrap:anywhere]">
              <code>{name}</code>{times > 1 ? ` ×${times}` : null}
            </li>
          ))}
          {hidden ? <li>{t(`and ${hidden} more`, `还有 ${hidden} 个`)}</li> : null}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * A `ReportRequest` in words (the open preset's, or the one step 1 made for a typed
 * question): the question, the Host agent's own answer when it gave one, how the report is
 * to be written, what the data holds and the sources, then the full JSON with a way to edit
 * a copy of it in the paste box. It is the Request tab of the page's Options panel.
 *
 * It starts folded to its first three lines, which begin with the question; a button
 * below shows the rest. Folded, everything after the question is inert, so a keyboard or
 * screen reader does not reach text that cannot be seen.
 */
export function RequestSummaryView({ request, json, t, locale, onEditCopy }: {
  request: Record<string, unknown>;
  /** The request as JSON text, shown as it is: a pasted request as written (see `requestText`). */
  json: string;
  t: Translate;
  locale: string;
  onEditCopy: () => void;
}) {
  const ids = useId();
  const [expanded, setExpanded] = useState(false);
  const rest = useRef<HTMLDivElement>(null);
  // Set before paint, so the folded text is never reachable, not even for a frame.
  useLayoutEffect(() => {
    if (rest.current) rest.current.inert = !expanded;
  }, [expanded]);
  const summary = describeReportRequest(request);
  // The request's own text is in the request's language; the labels follow the interface.
  const requestLang = summary.locale ?? undefined;
  return (
    <section className={sideSection} aria-labelledby={`${ids}-question`}>
      {/* Folded, the parts are plain blocks so the three lines are counted through them. */}
      <div id={`${ids}-request`} className={cn("report-request min-w-0 text-muted-foreground", expanded ? "grid grid-cols-[minmax(0,1fr)] gap-1.5" : "line-clamp-3")} data-expanded={expanded}>
        <h3 id={`${ids}-question`} className={sideHeading}>{t("Question", "问题")}</h3>
        <p className={cn(question, !expanded && "mt-1")} lang={requestLang}>{summary.question ?? t("The request has no question.", "请求里没有问题。")}</p>

        <div ref={rest} className={cn("report-request-rest min-w-0", expanded ? "grid grid-cols-[minmax(0,1fr)] gap-1.5" : "mt-1.5 block")}>
          {summary.answer ? (
            <>
              <h3 className={sideHeading}>{t("The Host agent's answer", "Host agent 的回答")}</h3>
              <p className="report-side-answer text-sm leading-normal whitespace-pre-line [overflow-wrap:anywhere]" lang={requestLang}>{summary.answer}</p>
            </>
          ) : null}
          {summary.instructions ? (
            <>
              <h3 className={sideHeading}>{t("Instructions", "写作要求")}</h3>
              <p className="report-side-instructions text-xs leading-normal whitespace-pre-line [overflow-wrap:anywhere]" lang={requestLang}>{summary.instructions}</p>
            </>
          ) : null}
          <h3 id={`${ids}-data`} className={sideHeading}>{t("Data", "数据")}</h3>
          <DataDescription data={summary.data} hasAnswer={summary.answer !== null} t={t} locale={locale} labelledBy={`${ids}-data`} />

          {summary.sources.length ? (
            <dl className={cn("report-side-facts mt-1", factList)}>
              <Fact wide label={t("Sources", "来源")}>
                <ul className="grid gap-1.5">
                  {summary.sources.map((source, index) => (
                    <li key={index} className="flex flex-wrap items-baseline gap-y-0.5">
                      {source.label !== null ? <span lang={requestLang}>{source.label}</span> : (
                        // Listed anyway, so a source is never silently missing; the checks name the problem.
                        <span className="report-source-unnamed">
                          {t("Source with no name", "没有名称的来源")}
                          {source.id !== null ? <> <code>{source.id}</code></> : null}
                        </span>
                      )}
                      {source.mock ? <span className="report-mock ml-1.5 inline-block rounded-full border border-warning-border bg-warning-surface px-1.5 align-[1px] text-xs leading-[17px] text-warning">{t("mock data", "模拟数据")}</span> : null}
                    </li>
                  ))}
                </ul>
              </Fact>
            </dl>
          ) : null}

          <details className={cn("report-request-json", panelDetails)}>
            <summary>{t("Request as JSON", "请求 JSON")}</summary>
            <pre tabIndex={0} lang="en" className={cn("max-h-[280px]", rawBlock)}>{json}</pre>
            <Button variant="outline" className="mt-2 h-auto min-h-10 whitespace-normal narrow:min-h-11" onClick={onEditCopy}>
              {t("Edit a copy in the paste box", "复制到粘贴框里修改")}
            </Button>
          </details>
        </div>
      </div>
      <Button
        variant="link"
        size="sm"
        className="-ml-1.5 h-auto min-h-8 justify-self-start px-1.5 text-xs font-semibold text-foreground narrow:min-h-11"
        aria-expanded={expanded}
        aria-controls={`${ids}-request`}
        onClick={() => setExpanded((open) => !open)}
      >
        {expanded ? t("Show less", "收起") : t("Show more", "展开")}
      </Button>
    </section>
  );
}

const question = "report-side-question text-sm leading-normal [overflow-wrap:anywhere]";

/** Where the open preset's saved result came from, for the Run tab of Options; never in the report. */
export function PresetProvenance({ entry, run, t, locale }: { entry: ReportPresetEntry; run: RunSummary | null; t: Translate; locale: string }) {
  const writer = entry.provenance === "model"
    ? t(`Model ${entry.model ?? run?.model ?? "unknown"}`, `模型 ${entry.model ?? run?.model ?? "未知"}`)
    : entry.provenance === "offline"
      ? t("Offline engine, no model", "离线引擎，没有调用模型")
      : t("Hand-authored; compiled without a model", "人工编写，编译时没有调用模型");
  const saved = formatSavedDay(entry.createdAt, locale);
  const runId = run?.runId ?? ("run_id" in entry.result ? entry.result.run_id : null);
  const heading = useId();
  return (
    <>
      <h3 id={heading} className={sideHeading}>{t("Saved result", "保存的结果")}</h3>
      <dl className={cn("report-preset-facts mt-1", factList)} aria-labelledby={heading}>
        <Fact label={t("Written by", "写作方")}>{writer}</Fact>
        {entry.promptVersion ? <Fact label={t("Prompt", "Prompt")}><code>{entry.promptVersion}</code></Fact> : null}
        <Fact label={t("Saved", "保存时间")}>{entry.benchmarkRun ? t(`${saved}, benchmark run ${entry.benchmarkRun}`, `${saved}，基准测试运行 ${entry.benchmarkRun}`) : saved}</Fact>
        {runId ? <Fact label={t("Run ID", "运行 ID")}><code>{runId}</code></Fact> : null}
        <Fact label={t("Data", "数据")}>{t("Mock data made up for this preset, not customer data", "为这个预设编的模拟数据，不是客户数据")}</Fact>
      </dl>
    </>
  );
}
