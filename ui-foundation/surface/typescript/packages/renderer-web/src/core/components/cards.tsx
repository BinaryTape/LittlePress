import type { CSSProperties } from "react";
import {
  buildOpenSourceEventAction,
  CiteSourceIcon,
  formatCodeLocation,
  HostBadgeImage,
  parseCiteSourceItem,
} from "../../answer/answerComponents.tsx";
import { validLinkUrl } from "../../answer/hostValues.ts";
import { resolveSurfaceLink } from "../SurfaceLink.tsx";
import { surfaceIsStreaming } from "../../controls/actionDispatch.ts";
import { isChineseLanguage, surfaceLanguage } from "../../controls/fieldMessages.ts";
import {
  isRecord,
  type A2uiJsonObject,
  readPointer,
  resolveRecordList,
  resolveStringList,
  resolveValue,
} from "../foundation.ts";
import { actionHandler, resolveAction, type ComponentRenderer } from "../runtime.tsx";
import { AtlasIcon, isRendererIconName } from "../AtlasIcon.tsx";
import { AtlasMedia, readMediaValue } from "../AtlasMedia.tsx";
import {
  ActionButton,
  EmptyComponent,
  accessibilityLabel,
  flag,
  numberFromRecord,
  numberValue,
  printPart,
  recordValue,
  records,
  renderChildren,
  stringFromRecord,
  text,
  withFallback,
} from "../component-support.tsx";
import { cellText } from "./comparisonTable.ts";
import { stepFlowState } from "./stepFlow.ts";

const renderChecklistCard: ComponentRenderer = (component, context) => {
  const heading = text(component, "heading", context);
  const summary = text(component, "summary", context);
  const recordItems = resolveRecordList(component.items, context.binding, context.valueFunctions);
  const items = recordItems.length > 0
    ? recordItems.map((item, index) => ({
        label: typeof item.label === "string" ? item.label : `Check ${index + 1}`,
        owner: typeof item.owner === "string" ? item.owner : null,
      }))
    : resolveStringList(component.items, context.binding, context.valueFunctions).map((label) => ({ label, owner: null }));

  return withFallback(
    component,
    items.length > 0,
    <section className="lp-card lp-checklist">
      {heading ? <p className="lp-heading" {...printPart(component, "title", "clamp")}>{heading}</p> : null}
      <ul className="lp-list lp-list-check">
        {items.map((item, index) => (
          <li key={`check-${index}`} className="lp-body">
            <span {...printPart(component, `itemLabel-${index}`)}>{item.label}</span>
            {item.owner ? (
              <span className="lp-meta" {...printPart(component, `owner-${index}`, "clamp")}>{item.owner}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {summary ? <p className="lp-caption" {...printPart(component, "summary", "clamp")}>{summary}</p> : null}
    </section>,
  );
};


const renderTermDeck: ComponentRenderer = (component, context) => {
  const items = resolveRecordList(component.items, context.binding, context.valueFunctions);
  if (items.length === 0) return <EmptyComponent component={component} />;
  const kicker = text(component, "kicker", context);
  const heading = text(component, "heading", context);

  return (
    <section className="lp-term-deck" aria-label={accessibilityLabel(component, context)}>
      {kicker ? <p className="lp-kicker" {...printPart(component, "kicker", "clamp")}>{kicker}</p> : null}
      {heading ? <h3 className="lp-title" {...printPart(component, "heading", "clamp")}>{heading}</h3> : null}
      <div className="lp-term-deck-grid">
        {items.map((item, index) => {
          const term = typeof item.title === "string" ? item.title : typeof item.term === "string" ? item.term : null;
          const detail =
            typeof item.body === "string" ? item.body : typeof item.detail === "string" ? item.detail : null;
          return (
            <article key={`${term ?? "term"}-${index}`} className="lp-term-card">
              {term ? <p className="lp-term-card-term" {...printPart(component, `term-${index}`, "clamp")}>{term}</p> : null}
              {detail ? <p className="lp-caption" {...printPart(component, `brief-${index}`, "clamp")}>{detail}</p> : null}
            </article>
          );
        })}
      </div>
    </section>
  );
};

// Atlas rule: 2-10 steps; longer records belong in a list.
const STEP_FLOW_MAX_STEPS = 10;

/** Item field named by a literal StepFlow prop such as titleField. */
function stepField(component: Parameters<ComponentRenderer>[0], key: string): string | null {
  const value = component[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

const renderStepFlow: ComponentRenderer = (component, context) => {
  const steps = records(component, context, "items", "steps").slice(0, STEP_FLOW_MAX_STEPS);
  const titleField = stepField(component, "titleField");
  const detailField = stepField(component, "detailField");
  const stateField = stepField(component, "stateField") ?? "state";
  const stepState = (step: A2uiJsonObject) => stepFlowState(stringFromRecord(step, stateField));
  // The optional header and footer lines, in the renderer visual contract's text roles.
  const kicker = text(component, "kicker", context);
  const headline = text(component, "headline", context);
  const body = text(component, "body", context);
  const caption = text(component, "caption", context);
  const explicitCurrent = numberValue(component, "current", context);
  const stateCurrent = steps.findIndex((step) => stepState(step) === "current");
  const completedCount = steps.filter((step) => stepState(step) === "done").length;
  const current = Math.max(
    0,
    Math.min(explicitCurrent ?? (stateCurrent >= 0 ? stateCurrent : completedCount), Math.max(steps.length - 1, 0)),
  );
  return withFallback(
    component,
    steps.length > 0,
    <section className="lp-step-flow" aria-label={accessibilityLabel(component, context)}>
      {kicker ? <p className="lp-kicker" {...printPart(component, "kicker", "clamp")}>{kicker}</p> : null}
      {headline ? <p className="lp-title" {...printPart(component, "headline", "clamp")}>{headline}</p> : null}
      {body ? <p className="lp-body" {...printPart(component, "body", "clamp")}>{body}</p> : null}
      <p className="lp-meta" {...printPart(component, "progress", "clamp")}>Step {Math.min(current + 1, steps.length)} of {steps.length}</p>
      <ol>
        {steps.map((step, index) => {
          const label = (titleField ? stringFromRecord(step, titleField) : stringFromRecord(step, "label", "title", "name"))
            ?? `Step ${index + 1}`;
          const detail = detailField ? stringFromRecord(step, detailField) : stringFromRecord(step, "detail", "body", "description");
          const state = stepState(step) ?? (index < current ? "done" : index === current ? "current" : "pending");
          return (
            <li key={`${label}-${index}`} data-state={state} aria-current={state === "current" ? "step" : undefined}>
              <span className="lp-step-marker" aria-hidden="true">{index + 1}</span>
              <div>
                <p className="lp-heading" {...printPart(component, "step", "clamp")}>{label}</p>
                {detail ? <p className="lp-caption" {...printPart(component, "detail", "clamp")}>{detail}</p> : null}
              </div>
            </li>
          );
        })}
      </ol>
      {caption ? <p className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</p> : null}
    </section>,
  );
};


// Atlas rule: 1-12 cells, values are editorial conclusions, never live counters. A
// marketing daily carries six to ten KPIs, so the strip wraps instead of stopping at
// four — and it never drops a cell, which the old slice(0, 4) silently did.
const METRIC_MAX_CELLS = 12;

/** Cells one row of the strip holds before it wraps; narrower cards halve it in CSS. */
const METRIC_ROW_CELLS = 4;

/** A metric value as drawn: a number the way a chart prints it ("1,284"), text as written. */
function metricValue(value: unknown): string {
  return cellText(value) ?? "—";
}

const renderMetricRow: ComponentRenderer = (component, context) => {
  const kicker = text(component, "kicker", context);
  const heading = text(component, "heading", context);
  const unit = text(component, "unit", context);
  const caption = text(component, "caption", context);
  const items = resolveRecordList(component.items, context.binding, context.valueFunctions).slice(
    0,
    METRIC_MAX_CELLS,
  );
  // Up to one row, each cell sized by its own emphasis. Past that the cells share a
  // fixed grid, because a track per cell would squeeze twelve of them into one line.
  const wraps = items.length > METRIC_ROW_CELLS;

  return withFallback(
    component,
    items.length > 0,
    <section className="lp-section lp-metric-strip">
      {kicker ? <p className="lp-kicker" {...printPart(component, "kicker", "clamp")}>{kicker}</p> : null}
      {heading ? <p className="lp-heading" {...printPart(component, "kicker", "clamp")}>{heading}</p> : null}
      {/* One unit for the whole strip heads the values, the way it heads the list beside a
          pie or ring; it is never glued onto a number. */}
      {unit ? <span className="lp-series-unit" {...printPart(component, "unit", "clamp")}>{unit}</span> : null}
      <div
        className={`lp-metric-row${wraps ? " wraps" : ""}`}
        style={{
          "--lp-stat-chars": Math.max(
            1,
            ...items.map((item) => metricValue(item.value).length),
          ),
          "--metric-columns": wraps
            ? `repeat(${METRIC_ROW_CELLS}, minmax(0, 1fr))`
            : items
                .map((item) => (item.emphasis === "primary" ? "minmax(0, 1.22fr)" : "minmax(0, 1fr)"))
                .join(" "),
        } as CSSProperties}
      >
        {items.map((item, index) => {
          const value = metricValue(item.value);
          const itemId = typeof item.id === "string" ? item.id : `metric-${index}`;
          const icon = typeof item.icon === "string" ? item.icon : null;
          return (
            <div
              key={itemId}
              className="lp-metric"
              data-emphasis={item.emphasis === "primary" ? "primary" : undefined}
              // A primary cell is 1.22 times as wide; the value is sized for the narrowest
              // cell of the strip, so the wider one must not come out a size larger.
              style={
                !wraps && item.emphasis === "primary" && items.some((other) => other.emphasis !== "primary")
                  ? ({ "--lp-stat-scale": 1 / 1.22 } as CSSProperties)
                  : undefined
              }
            >
              {isRendererIconName(icon) ? <AtlasIcon name={icon} size="sm" tone="muted" /> : null}
              <b
                className={[
                  "lp-stat-num",
                  value.length > 5 ? "is-long" : "",
                  value.length > 7 ? "is-very-long" : "",
                ].filter(Boolean).join(" ")}
                {...printPart(component, `value-${index}`, "clamp")}
              >
                {/* The value never wraps and is never cut, so it is the type that gives way:
                    the inner span may shrink below the pack's stat size when the cell is
                    narrower than the digits. Every cell reads the strip's longest value,
                    so one strip keeps one size. */}
                <span className="lp-stat-fit">{value}</span>
              </b>
              <span className="lp-stat-label" {...printPart(component, `label-${index}`, "clamp")}>
                {typeof item.label === "string" ? item.label : `Metric ${index + 1}`}
              </span>
            </div>
          );
        })}
      </div>
      {caption ? <p className="lp-caption" {...printPart(component, "caption", "clamp")}>{caption}</p> : null}
    </section>,
  );
};

const insightVariantLabels: Record<string, string> = {
  finding: "Finding",
  tension: "Tension",
  takeaway: "Takeaway",
  opportunity: "Opportunity",
  warning: "Watch",
};

const renderInsightCard: ComponentRenderer = (component, context) => {
  const variant = typeof component.variant === "string" ? component.variant : "finding";
  const kicker = text(component, "kicker", context) ?? insightVariantLabels[variant] ?? variant;
  const heading = text(component, "heading", context) ?? text(component, "title", context) ?? text(component, "headline", context);
  const body = text(component, "body", context) ?? text(component, "text", context);
  return withFallback(
    component,
    Boolean(heading || body),
    <aside className={`lp-card lp-insight lp-insight-${variant}`} aria-label={accessibilityLabel(component, context)}>
      <p className="lp-kicker" {...printPart(component, "kicker", "clamp")}>{kicker}</p>
      {heading ? <p className="lp-title" {...printPart(component, "heading", "clamp")}>{heading}</p> : null}
      {body ? <p className="lp-body" {...printPart(component, "body", "clamp")}>{body}</p> : null}
    </aside>,
  );
};


const renderSourcesPanel: ComponentRenderer = (component, context) => {
  const zh = isChineseLanguage(surfaceLanguage(context.state?.rendererHints));
  const heading = text(component, "heading", context) ?? (zh ? "来源" : "Sources");
  const items = resolveRecordList(component.items, context.binding, context.valueFunctions);
  const streaming = surfaceIsStreaming(context.state);

  return withFallback(
    component,
    items.length > 0,
    <section className="lp-card tonal lp-sources">
      {heading ? <p className="lp-kicker default" {...printPart(component, "heading", "clamp")}>{heading}</p> : null}
      {items.map((item, index) => {
        const parsed = parseCiteSourceItem(item, index + 1);
        const kind = parsed?.kind ?? (item.kind === "code" || item.kind === "file" ? item.kind : "web");
        const title = parsed?.title ?? (typeof item.title === "string" && item.title.trim() ? item.title : `Source ${index + 1}`);
        const rawUrl = typeof item.url === "string" && item.url.trim() ? item.url.trim() : null;
        const openableUrl = validLinkUrl(rawUrl);
        const site = parsed?.site ?? (typeof item.site === "string" && item.site.trim() ? item.site.trim() : null);
        const excerpt = parsed?.excerpt ?? (typeof item.excerpt === "string" && item.excerpt.trim() ? item.excerpt.trim() : null);
        const faviconUrl = parsed?.faviconUrl
          ?? (typeof item.faviconUrl === "string"
            ? item.faviconUrl
            : typeof item.favicon_url === "string"
              ? item.favicon_url
              : null);
        const sourceId = typeof item.id === "string" && item.id.trim() ? item.id.trim() : null;
        const metaLine = (() => {
          if (parsed?.kind === "code" && parsed.path && parsed.lineStart !== undefined) {
            const loc = formatCodeLocation(parsed.path, parsed.lineStart, parsed.lineEnd);
            return site ? `${loc} · ${site}` : loc;
          }
          if (parsed?.kind === "file" && parsed.fileName) {
            const loc = parsed.path && parsed.path !== parsed.fileName ? parsed.path : parsed.fileName;
            return site ? `${loc} · ${site}` : loc;
          }
          if (site && rawUrl) return `${site} · ${rawUrl}`;
          return site ?? rawUrl;
        })();
        const rawUrlAction = openableUrl
          ? { functionCall: { call: "openUrl", args: { url: openableUrl } } }
          : undefined;
        const resolvedUrlLink = !streaming && openableUrl && rawUrlAction
          ? resolveSurfaceLink(
              openableUrl,
              rawUrlAction,
              component,
              context,
              { index, url: openableUrl },
              `items/${index}/open`,
            )
          : null;
        const rawOpenSource = !openableUrl && !streaming && sourceId && (kind === "code" || kind === "file")
          ? buildOpenSourceEventAction(sourceId)
          : undefined;
        const resolvedOpenSource = rawOpenSource
          ? resolveAction(rawOpenSource, component, context, {}, `items/${index}/open`)
          : undefined;
        const hostAcceptsOpenSource = Boolean(
          resolvedOpenSource && context.actionSession?.hostAccepts(resolvedOpenSource),
        );
        const onOpenSource = hostAcceptsOpenSource && rawOpenSource
          ? actionHandler(rawOpenSource, component, context, {}, `items/${index}/open`)
          : undefined;
        const onOpenUrl = resolvedUrlLink?.activate;
        const urlDisabled = streaming || !onOpenUrl || onOpenUrl.disabled === true;
        const sourceDisabled = streaming || !onOpenSource || onOpenSource.disabled === true;
        const iconEl = parsed ? (
          <CiteSourceIcon
            source={parsed}
            size={18}
            imgClassName="lp-source-favicon"
            initialClassName="lp-source-initial"
            kindIconClassName="lp-source-kind-icon"
            context={context}
            streaming={streaming}
          />
        ) : (
          <HostBadgeImage
            url={faviconUrl}
            label={site ?? title}
            size={18}
            imgClassName="lp-source-favicon"
            initialClassName="lp-source-initial"
            context={context}
            streaming={streaming}
          />
        );
        const body = (
          <>
            {iconEl}
            <span className="lp-row-main">
              <span className="lp-heading" {...printPart(component, `source-${index}`, "clamp")}>
                {title}
              </span>
              {metaLine ? (
                <span className="lp-meta" {...printPart(component, `excerpt-${index}`, "clamp")}>
                  {metaLine}
                </span>
              ) : null}
              {excerpt ? <span className="lp-meta lp-source-excerpt">{excerpt}</span> : null}
            </span>
          </>
        );
        if (resolvedUrlLink && resolvedUrlLink.mode === "host" && !streaming) {
          return (
            <button
              key={`source-${index}`}
              type="button"
              className="lp-row lp-source-row"
              data-source-kind={kind}
              data-action-key={`items/${index}/open`}
              disabled={urlDisabled}
              aria-disabled={urlDisabled ? true : undefined}
              aria-busy={onOpenUrl?.pending ? true : undefined}
              onClick={() => {
                if (!urlDisabled) onOpenUrl?.();
              }}
            >
              {body}
            </button>
          );
        }
        if (resolvedUrlLink && resolvedUrlLink.mode === "default" && resolvedUrlLink.safeUrl && !streaming) {
          const isHttp = /^https?:\/\//i.test(resolvedUrlLink.safeUrl);
          return (
            <a
              key={`source-${index}`}
              className="lp-row lp-source-row"
              data-source-kind={kind}
              href={resolvedUrlLink.safeUrl}
              target={isHttp ? "_blank" : undefined}
              rel={isHttp ? "noopener noreferrer" : undefined}
              referrerPolicy={isHttp ? "no-referrer" : undefined}
              data-action-key={`items/${index}/open`}
              aria-disabled={urlDisabled ? true : undefined}
              aria-busy={onOpenUrl?.pending ? true : undefined}
              onClick={(event) => {
                event.preventDefault();
                if (!urlDisabled) onOpenUrl?.();
              }}
            >
              {body}
            </a>
          );
        }
        if (hostAcceptsOpenSource && onOpenSource && !streaming) {
          return (
            <button
              key={`source-${index}`}
              type="button"
              className="lp-row lp-source-row"
              data-source-kind={kind}
              data-action-key={`items/${index}/open`}
              disabled={sourceDisabled}
              aria-busy={onOpenSource.pending ? true : undefined}
              onClick={() => {
                if (!sourceDisabled) onOpenSource();
              }}
            >
              {body}
            </button>
          );
        }
        return (
          <div
            key={`source-${index}`}
            className="lp-row lp-source-row"
            data-source-kind={kind}
            data-streaming={streaming ? "true" : undefined}
          >
            {body}
          </div>
        );
      })}
    </section>,
  );
};


function formatTimestamp(ms: unknown): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

const renderChapterTimeline: ComponentRenderer = (component, context) => {
  const chapters = resolveRecordList(component.items, context.binding, context.valueFunctions);
  const showTimestamps = flag(component, "showTimestamps", context) ?? true;
  const showProgress = flag(component, "showProgress", context) ?? false;
  const progressPath = typeof component.progressPath === "string" ? component.progressPath : null;
  const positionMs = progressPath ? readPointer(context.binding.dataModel, progressPath) : null;
  const position = typeof positionMs === "number" ? positionMs : null;

  return withFallback(
    component,
    chapters.length > 0,
    <section className="lp-section lp-timeline">
      {chapters.map((chapter, index) => {
        const startMs = chapter.startMs;
        // ADR 0004 N1 disposition 4: the row index is appended by the renderer,
        // because the whole list is bound as one DynamicValue.
        const onSelect = actionHandler(component.itemAction, component, context, {
          index,
          chapterId: typeof chapter.id === "string" ? chapter.id : undefined,
        });
        const played = showProgress && position !== null && typeof startMs === "number" && position >= startMs;

        return (
          <div key={typeof chapter.id === "string" ? chapter.id : `chapter-${index}`} className="lp-row">
            {showTimestamps ? (
              <span className="lp-meta lp-timeline-time" {...printPart(component, "timestamp", "clamp")}>
                {formatTimestamp(startMs) ?? stringFromRecord(chapter, "time") ?? "--:--"}
              </span>
            ) : null}
            <button type="button" className="lp-row-main" onClick={onSelect} aria-disabled={onSelect?.disabled} aria-busy={onSelect?.pending} disabled={!onSelect || onSelect.disabled}>
              <span className="lp-heading" {...printPart(component, `title-${index}`, "clamp")}>
                {typeof chapter.title === "string" ? chapter.title : `Chapter ${index + 1}`}
              </span>
              {showProgress ? (
                <span className="lp-progress" aria-hidden="true">
                  <span className={played ? "on" : ""} />
                </span>
              ) : null}
            </button>
          </div>
        );
      })}
    </section>,
  );
};


export {
  renderChecklistCard,
  renderTermDeck,
  renderStepFlow,
  renderMetricRow,
  renderInsightCard,
  renderSourcesPanel,
  renderChapterTimeline,
};
