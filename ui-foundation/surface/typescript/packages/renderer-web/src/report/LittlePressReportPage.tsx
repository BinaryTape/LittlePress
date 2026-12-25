import { useId, useMemo, useRef } from "react";

import { isChineseLanguage, surfaceLanguage } from "../controls/fieldMessages.ts";
import { A2uiSurface, type A2uiSurfaceProps } from "../core/A2uiSurface.tsx";
import { useSurfaceAppearance } from "../core/appearance/react.tsx";
import { readA2uiSurfaceState } from "../index.ts";
import type { A2uiSurfaceHandle } from "./locate.ts";

/** What the page shows of the `ReportDocument` the Report API returns; other fields are ignored. */
export type LittlePressReport = {
  title: string;
  question?: string | null;
  /** What the reader must check before trusting the report. */
  issues?: readonly { message: string }[];
  /** The table of contents; each target is a heading in `body`. */
  sections?: readonly { id: string; title: string; target: { component_id: string } }[];
  /** The sources named in the request; `mock` marks made-up numbers. */
  sources?: readonly { label: string; mock?: boolean }[];
  /** The report's `SurfaceArtifact`. */
  body: unknown;
};

export type LittlePressReportPageProps =
  & { report: LittlePressReport }
  // The body's own settings. The page sets the rest, and its look comes from `LittlePressAppearance`.
  & Omit<A2uiSurfaceProps, "state" | "stream" | "layout" | "frame" | "pack" | "mode">;

/**
 * A whole report: its title, the question it answers, what to check, the contents, the body and
 * the sources. An entry of the contents moves the reader to its section. The page scrolls with the
 * Host's page and prints as one document. A new `report` redraws in place, so a draft and the
 * finished report can use the same element.
 */
export function LittlePressReportPage({ report, className, ...bodyProps }: LittlePressReportPageProps) {
  const { issues = [], sections = [], sources = [] } = report;
  const id = useId();
  const body = useRef<A2uiSurfaceHandle>(null);
  const { appearance, attributes } = useSurfaceAppearance();
  const state = useMemo(() => readA2uiSurfaceState(report.body), [report.body]);
  // The labels are in the report's language, like the renderer's own texts inside the body.
  const language = surfaceLanguage(state?.rendererHints);
  const chinese = isChineseLanguage(language);
  return (
    <article
      {...attributes}
      className={`a2ui-surface lp-report ${className ?? ""}`.trim()}
      lang={language}
      aria-labelledby={`${id}-title`}
    >
      <h1 id={`${id}-title`} className="lp-report-title">{report.title}</h1>
      {report.question ? (
        <p className="lp-report-question">
          <span className="lp-report-label">{chinese ? "问题" : "Question"}</span>
          {report.question}
        </p>
      ) : null}
      {issues.length > 0 ? (
        <section className="lp-report-issues" aria-labelledby={`${id}-issues`}>
          <h2 id={`${id}-issues`}>{chinese ? "需要核实" : "Needs checking"}</h2>
          <ul>{issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
        </section>
      ) : null}
      {sections.length > 0 ? (
        <nav className="lp-report-contents" aria-label={chinese ? "章节" : "Sections"}>
          <ol>
            {sections.map((section) => (
              <li key={section.id}>
                <button
                  type="button"
                  onClick={() => body.current?.locateComponent(section.target.component_id, { behavior: appearance.reducedMotion ? "auto" : "smooth" })}
                >
                  {section.title}
                </button>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
      <A2uiSurface {...bodyProps} ref={body} state={state} layout="flow" frame="none" />
      {sources.length > 0 ? (
        <footer className="lp-report-sources">
          <span className="lp-report-label">{chinese ? "数据来源" : "Sources"}</span>
          <ul>
            {sources.map((source, index) => (
              <li key={index}>{source.label}{source.mock ? (chinese ? "（示例数据）" : " (sample data)") : null}</li>
            ))}
          </ul>
        </footer>
      ) : null}
    </article>
  );
}
