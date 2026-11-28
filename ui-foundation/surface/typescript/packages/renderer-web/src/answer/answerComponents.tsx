import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { isRecord, type A2uiComponent } from "../core/messages.ts";
import { readPointer } from "../core/pointer.ts";
import { isChineseLanguage, surfaceLanguage } from "../controls/fieldMessages.ts";
import { surfaceIsStreaming } from "../controls/actionDispatch.ts";
import { actionHandler, readFallback, resolveAction, type ComponentRenderer, type RenderContext } from "../core/context.ts";
import { renderChildren, withFallback } from "../core/component-support.tsx";
import { layoutTableColumns, placeTableCells, tableGroupStarts, type MeasuredCell, type PlacedCell } from "./tableLayout.ts";
import { LucideIcon } from "../core/LucideIcon.tsx";
import { renderSurfaceLink, SurfaceLink } from "../core/SurfaceLink.tsx";
import { useSurfaceImage } from "../core/useSurfaceImage.ts";
import { mathElement } from "./math.tsx";
import { validDisplayText, validImageUrl, validLinkUrl } from "./hostValues.ts";

/*
 * The whole-answer components (`contracts/fixtures/renderer/answer-blocks.json`). The server
 * compiler turns Markdown into these; nothing here parses Markdown. A block marked
 * `streaming` is replaced in place by the next component with the same id, and its links
 * cannot be tapped until it is done, so a link's identity (component id + the span's path
 * in the props) cannot move to another link while the spans still change.
 */

type Span = { text: string; marks?: string[]; action?: unknown; math?: unknown; cite?: unknown; entity?: unknown };

export type CiteSourceKind = "web" | "code" | "file";

export type CiteSourceRecord = {
  id: string;
  kind: CiteSourceKind;
  index: number;
  title: string;
  url?: string;
  site?: string;
  faviconUrl?: string;
  excerpt?: string;
  path?: string;
  lineStart?: number;
  lineEnd?: number;
  preview?: string;
  previewStartLine?: number;
  fileName?: string;
};

const MAX_SOURCE_LINE_NUMBER = 1_000_000;
const MAX_SOURCE_PREVIEW_LENGTH = 4_000;
const MAX_SOURCE_PREVIEW_LINES = 40;

export function splitCodePreviewLines(preview: string): string[] {
  const normalized = preview.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed.split("\n");
}

function positiveLineNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_SOURCE_LINE_NUMBER) {
    return undefined;
  }
  return value;
}

export function formatCodeLocation(path: string, lineStart: number, lineEnd?: number): string {
  return lineEnd !== undefined && lineEnd > lineStart ? `${path}:${lineStart}-${lineEnd}` : `${path}:${lineStart}`;
}

export function citeSourcePillLabel(source: CiteSourceRecord): string {
  if (source.kind === "code" && source.path && source.lineStart !== undefined) {
    return formatCodeLocation(source.path, source.lineStart, source.lineEnd);
  }
  if (source.kind === "file" && source.fileName) {
    return source.fileName;
  }
  return source.site ?? source.title;
}

export function parseCiteSourceItem(item: Record<string, unknown>, fallbackIndex = 1): CiteSourceRecord | null {
  if (typeof item.id !== "string" || !item.id.trim()) return null;
  const rawKind = item.kind;
  const kind: CiteSourceKind =
    rawKind === undefined ? "web" : rawKind === "web" || rawKind === "code" || rawKind === "file" ? rawKind : (null as never);
  if (!kind) return null;
  const title = validDisplayText(item.title, 200);
  if (title === null) return null;
  const url = validLinkUrl(item.url) ?? undefined;
  const site = validDisplayText(item.site, 120) ?? undefined;
  const faviconUrl = safeImageUrl(item.faviconUrl ?? item.favicon_url) ?? undefined;
  const excerpt = validDisplayText(item.excerpt, 500) ?? undefined;
  const index = typeof item.index === "number" && Number.isInteger(item.index) && item.index >= 1 ? item.index : fallbackIndex;

  if (kind === "web") {
    if (!url) return null;
    return { id: item.id, kind, index, title, url, site: site ?? title, faviconUrl, excerpt };
  }

  if (kind === "code") {
    const path = validDisplayText(item.path, 400);
    const lineStart = positiveLineNumber(item.lineStart ?? item.line_start);
    if (path === null || lineStart === undefined) return null;
    const rawLineEnd = item.lineEnd ?? item.line_end;
    let lineEnd: number | undefined;
    if (rawLineEnd !== undefined && rawLineEnd !== null) {
      const parsedEnd = positiveLineNumber(rawLineEnd);
      if (parsedEnd === undefined || parsedEnd < lineStart) return null;
      lineEnd = parsedEnd;
    }
    let preview: string | undefined;
    let previewStartLine: number | undefined;
    const rawPreview = item.preview;
    const rawPreviewStart = item.previewStartLine ?? item.preview_start_line;
    if (rawPreview !== undefined && rawPreview !== null) {
      const validPreview = validDisplayText(rawPreview, MAX_SOURCE_PREVIEW_LENGTH);
      const validStart = positiveLineNumber(rawPreviewStart);
      if (validPreview !== null && validStart !== undefined && splitCodePreviewLines(validPreview).length <= MAX_SOURCE_PREVIEW_LINES) {
        preview = validPreview;
        previewStartLine = validStart;
      }
    }
    return {
      id: item.id,
      kind,
      index,
      title,
      url,
      site,
      faviconUrl,
      excerpt,
      path,
      lineStart,
      lineEnd,
      preview,
      previewStartLine,
    };
  }

  // kind === "file"
  const fileName = validDisplayText(item.fileName ?? item.file_name, 200);
  if (fileName === null) return null;
  const path = validDisplayText(item.path, 400) ?? undefined;
  return { id: item.id, kind, index, title, url, site, faviconUrl, excerpt, path, fileName };
}

export function buildOpenSourceEventAction(sourceId: string) {
  return {
    event: {
      name: "openSource",
      context: {
        id: sourceId,
        _littlepress: {
          handler: "host",
          risk: "low",
          loadingBehavior: "component",
          invokesModel: false,
        },
      },
    },
  };
}

export function CiteSourceIcon({
  source,
  size,
  imgClassName,
  initialClassName,
  kindIconClassName,
  context,
  streaming,
}: {
  source: CiteSourceRecord;
  size: number;
  imgClassName: string;
  initialClassName: string;
  kindIconClassName: string;
  context: RenderContext;
  streaming: boolean;
}) {
  if (source.kind === "code") {
    return (
      <span className={kindIconClassName} aria-hidden="true">
        <LucideIcon name="file-code" size="sm" decorative />
      </span>
    );
  }
  if (source.kind === "file") {
    return (
      <span className={kindIconClassName} aria-hidden="true">
        <LucideIcon name="file-text" size="sm" decorative />
      </span>
    );
  }
  return (
    <HostBadgeImage
      url={source.faviconUrl}
      label={source.site ?? source.title}
      size={size}
      imgClassName={imgClassName}
      initialClassName={initialClassName}
      context={context}
      streaming={streaming}
    />
  );
}

type EntityFieldRecord = { label: string; value: string };

type EntityRecord = {
  id: string;
  name: string;
  category: string;
  imageUrl?: string;
  subtitle?: string;
  fields?: EntityFieldRecord[];
  url?: string;
};

function safeImageUrl(value: unknown): string | null {
  return validImageUrl(value);
}

function monogramInitial(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "•";
  return Array.from(trimmed)[0].toUpperCase();
}

/**
 * Renders a Host-supplied image through the unified Host image entry point (`context.images`
 * or `context.imageLoader`). Without `imageLoader`, valid `http://`, `https://`, and
 * `data:image/*` URLs render directly with `referrerPolicy="no-referrer"`; when `imageLoader`
 * is supplied, returning `null` keeps the monogram placeholder and never falls back.
 */
export function HostBadgeImage({
  url,
  label,
  size,
  imgClassName,
  initialClassName,
  context,
  streaming,
}: {
  url: string | null | undefined;
  label: string;
  size: number;
  imgClassName: string;
  initialClassName: string;
  context: RenderContext;
  streaming: boolean;
}) {
  const { src, onError } = useSurfaceImage(url, context, { streaming });
  if (src) {
    return (
      <img
        className={imgClassName}
        src={src}
        alt=""
        width={size}
        height={size}
        referrerPolicy="no-referrer"
        onError={onError}
      />
    );
  }
  return (
    <span className={initialClassName} aria-hidden="true">
      {monogramInitial(label)}
    </span>
  );
}

function readCiteSource(sourceId: string, dataModel: unknown): CiteSourceRecord | null {
  const list = readPointer(dataModel, "/answer/sources");
  if (!Array.isArray(list)) return null;
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!isRecord(item) || item.id !== sourceId) continue;
    return parseCiteSourceItem(item, i + 1);
  }
  return null;
}

function readEntityRecord(entityId: string, dataModel: unknown): EntityRecord | null {
  const map = readPointer(dataModel, "/answer/entities");
  if (!isRecord(map)) return null;
  const item = map[entityId];
  if (!isRecord(item) || typeof item.name !== "string" || typeof item.category !== "string") return null;
  const fields = Array.isArray(item.fields)
    ? item.fields
        .filter((f): f is EntityFieldRecord => isRecord(f) && typeof f.label === "string" && typeof f.value === "string")
        .map((f) => ({ label: f.label, value: f.value }))
    : undefined;
  return {
    id: entityId,
    name: item.name,
    category: item.category,
    imageUrl: safeImageUrl(item.imageUrl ?? item.image_url) ?? undefined,
    subtitle: typeof item.subtitle === "string" && item.subtitle.trim() ? item.subtitle : undefined,
    fields: fields?.length ? fields : undefined,
    url: validLinkUrl(item.url) ?? undefined,
  };
}

function useInlinePopover(open: boolean, setOpen: (next: boolean) => void) {
  const wrapperRef = useRef<HTMLSpanElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [offset, setOffset] = useState<{ left: number; top: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setOffset(null);
      return;
    }
    const update = () => {
      const trigger = triggerRef.current;
      const panel = panelRef.current;
      if (!trigger || !panel || typeof window === "undefined") return;
      const vw = document.documentElement?.clientWidth || window.innerWidth;
      const vh = document.documentElement?.clientHeight || window.innerHeight;
      if (vw <= 0 || vh <= 0) return;
      const margin = 8;
      const gap = 6;
      const tRect = trigger.getBoundingClientRect();
      const pRect = panel.getBoundingClientRect();
      const maxHeight = Math.max(120, vh - margin * 2);
      const pWidth = Math.min(pRect.width || 260, Math.max(120, vw - margin * 2));
      const pHeight = Math.min(pRect.height || 140, maxHeight);
      const spaceBelow = vh - margin - (tRect.bottom + gap);
      const spaceAbove = tRect.top - gap - margin;
      const belowY = tRect.bottom + gap;
      const aboveY = tRect.top - gap - pHeight;
      const chosenY = spaceBelow >= pHeight
        ? belowY
        : spaceAbove >= pHeight
          ? aboveY
          : spaceBelow >= spaceAbove
            ? belowY
            : aboveY;
      const clampedX = Math.max(margin, Math.min(tRect.left, Math.max(margin, vw - pWidth - margin)));
      const clampedY = Math.max(margin, Math.min(chosenY, Math.max(margin, vh - pHeight - margin)));
      setOffset({
        left: Math.round(clampedX),
        top: Math.round(clampedY),
        maxHeight: Math.floor(maxHeight),
      });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      const wrapper = wrapperRef.current;
      if (!wrapper) return;
      const path = typeof event.composedPath === "function" ? event.composedPath() : [];
      if (path.includes(wrapper) || (event.target instanceof Node && wrapper.contains(event.target))) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, setOpen]);

  const closeAndReturnFocus = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  return { wrapperRef, triggerRef, panelRef, offset, closeAndReturnFocus };
}

function CitePill({
  sourceId,
  fallbackText,
  path,
  component,
  context,
  blockStreaming,
}: {
  sourceId: string;
  fallbackText: string;
  path: string;
  component: A2uiComponent;
  context: RenderContext;
  blockStreaming: boolean;
}) {
  const source = readCiteSource(sourceId, context.state?.dataModel);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const isStreaming = blockStreaming || surfaceIsStreaming(context.state);
  const zh = chinese(context);

  useEffect(() => {
    if (isStreaming && open) setOpen(false);
  }, [isStreaming, open]);

  const { wrapperRef, triggerRef, panelRef, offset, closeAndReturnFocus } = useInlinePopover(open, setOpen);

  if (!source) return <>{fallbackText}</>;

  const pillLabel = citeSourcePillLabel(source);
  const iconNode = (
    <CiteSourceIcon
      source={source}
      size={14}
      imgClassName="lp-cite-favicon"
      initialClassName="lp-cite-initial"
      kindIconClassName="lp-cite-kind-icon"
      context={context}
      streaming={isStreaming}
    />
  );

  const openUrlRawAction = source.url
    ? { functionCall: { call: "openUrl", args: { url: source.url } } }
    : undefined;
  const rawOpenSource = !source.url ? buildOpenSourceEventAction(source.id) : undefined;
  const resolvedOpenSource = rawOpenSource
    ? resolveAction(rawOpenSource, component, context, {}, `${path}/open`)
    : undefined;
  const hostAcceptsOpenSource = Boolean(
    !isStreaming && resolvedOpenSource && context.actionSession?.hostAccepts(resolvedOpenSource),
  );
  const openSourceAction = hostAcceptsOpenSource && rawOpenSource
    ? actionHandler(rawOpenSource, component, context, {}, `${path}/open`)
    : undefined;

  if (isStreaming) {
    return (
      <span className="lp-cite-pill" data-streaming="true" data-source-id={source.id} data-source-kind={source.kind}>
        {iconNode}
        <span className="lp-cite-label">{pillLabel}</span>
      </span>
    );
  }

  const previewLines = source.kind === "code" && source.preview && source.previewStartLine !== undefined
    ? splitCodePreviewLines(source.preview)
    : null;
  const highlightStart = source.lineStart ?? 1;
  const highlightEnd = Math.max(highlightStart, source.lineEnd ?? highlightStart);

  return (
    <span ref={wrapperRef} className="lp-inline-popover-anchor" data-open={open ? "true" : "false"}>
      <button
        ref={triggerRef}
        type="button"
        className="lp-cite-pill"
        data-source-id={source.id}
        data-source-kind={source.kind}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${pillLabel}: ${source.title}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        {iconNode}
        <span className="lp-cite-label">{pillLabel}</span>
      </button>
      {open ? (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-label={source.title}
          tabIndex={-1}
          className="lp-inline-popover-panel"
          data-source-kind={source.kind}
          style={offset ? { left: `${offset.left}px`, top: `${offset.top}px`, maxHeight: `${offset.maxHeight}px` } : undefined}
        >
          <div className="lp-inline-popover-header">
            <span className="lp-inline-popover-source">
              {iconNode}
              <span className="lp-inline-popover-site">{pillLabel}</span>
            </span>
            <button
              type="button"
              className="lp-inline-popover-close"
              aria-label={zh ? "关闭" : "Close"}
              onClick={closeAndReturnFocus}
            >
              <LucideIcon name="x" size="sm" decorative />
            </button>
          </div>
          <div className="lp-inline-popover-body">
            <div className="lp-inline-popover-title">{source.title}</div>
            {source.kind === "file" && source.path && source.path !== source.fileName ? (
              <div className="lp-cite-file-path">{source.path}</div>
            ) : null}
            {source.excerpt ? <p className="lp-inline-popover-excerpt">{source.excerpt}</p> : null}
            {previewLines && source.previewStartLine !== undefined ? (
              <div className="lp-cite-code-preview" role="region" aria-label={pillLabel}>
                <pre className="lp-cite-code-pre">
                  <code>
                    {previewLines.map((line, idx) => {
                      const lineNumber = source.previewStartLine! + idx;
                      const highlighted = lineNumber >= highlightStart && lineNumber <= highlightEnd;
                      return (
                        <span
                          key={lineNumber}
                          className="lp-cite-code-line"
                          data-line={lineNumber}
                          data-highlighted={highlighted ? "true" : undefined}
                        >
                          <span className="lp-cite-code-gutter" aria-hidden="true">{lineNumber}</span>
                          <span className="lp-cite-code-text">{line.length > 0 ? line : " "}</span>
                        </span>
                      );
                    })}
                  </code>
                </pre>
              </div>
            ) : null}
            {source.url && openUrlRawAction ? (
              <div className="lp-inline-popover-actions">
                <SurfaceLink
                  url={source.url}
                  action={openUrlRawAction}
                  component={component}
                  context={context}
                  actionKey={`${path}/open`}
                  className="lp-inline-popover-open"
                >
                  {zh ? "打开" : "Open"}
                </SurfaceLink>
              </div>
            ) : hostAcceptsOpenSource && openSourceAction ? (
              <div className="lp-inline-popover-actions">
                <button
                  type="button"
                  className="lp-inline-popover-open"
                  data-action-key={`${path}/open`}
                  disabled={openSourceAction.disabled === true}
                  aria-busy={openSourceAction.pending ? true : undefined}
                  onClick={() => {
                    if (!openSourceAction.disabled) openSourceAction();
                  }}
                >
                  {zh ? "打开" : "Open"}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </span>
  );
}

function EntityPill({
  entityId,
  fallbackText,
  path,
  component,
  context,
  blockStreaming,
}: {
  entityId: string;
  fallbackText: string;
  path: string;
  component: A2uiComponent;
  context: RenderContext;
  blockStreaming: boolean;
}) {
  const entity = readEntityRecord(entityId, context.state?.dataModel);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const isStreaming = blockStreaming || surfaceIsStreaming(context.state);
  const zh = chinese(context);

  useEffect(() => {
    if (isStreaming && open) setOpen(false);
  }, [isStreaming, open]);

  const { wrapperRef, triggerRef, panelRef, offset, closeAndReturnFocus } = useInlinePopover(open, setOpen);

  if (!entity) return <>{fallbackText}</>;

  const rawDetailAction = {
    event: {
      name: "openEntityDetail",
      context: {
        entityId: entity.id,
        name: entity.name,
        category: entity.category,
        ...(entity.subtitle ? { subtitle: entity.subtitle } : {}),
        ...(entity.url ? { url: entity.url } : {}),
        ...(entity.imageUrl ? { imageUrl: entity.imageUrl } : {}),
        ...(entity.fields ? { fields: entity.fields } : {}),
      },
    },
  };
  const resolvedDetail = resolveAction(rawDetailAction, component, context, {}, `${path}/entity`);
  const openUrlRawAction = entity.url
    ? { functionCall: { call: "openUrl", args: { url: entity.url } } }
    : undefined;

  if (isStreaming) {
    return (
      <span className="lp-entity-pill" data-streaming="true" data-entity-id={entity.id}>
        {entity.name}
      </span>
    );
  }

  const handleActivate = () => {
    if (resolvedDetail && context.actionSession?.hostAccepts(resolvedDetail)) {
      context.actionSession.dispatch(resolvedDetail, context);
      return;
    }
    setOpen((prev) => !prev);
  };

  return (
    <span ref={wrapperRef} className="lp-inline-popover-anchor" data-open={open ? "true" : "false"}>
      <button
        ref={triggerRef}
        type="button"
        className="lp-entity-pill"
        data-entity-id={entity.id}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={handleActivate}
      >
        {entity.name}
      </button>
      {open ? (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-label={entity.name}
          tabIndex={-1}
          className="lp-inline-popover-panel lp-entity-card"
          style={offset ? { left: `${offset.left}px`, top: `${offset.top}px`, maxHeight: `${offset.maxHeight}px` } : undefined}
        >
          <div className="lp-inline-popover-header">
            <span className="lp-entity-card-category">{entity.category}</span>
            <button
              type="button"
              className="lp-inline-popover-close"
              aria-label={zh ? "关闭" : "Close"}
              onClick={closeAndReturnFocus}
            >
              <LucideIcon name="x" size="sm" decorative />
            </button>
          </div>
          <div className="lp-inline-popover-body">
            <div className="lp-entity-card-head">
              <HostBadgeImage
                url={entity.imageUrl}
                label={entity.name}
                size={36}
                imgClassName="lp-entity-card-image"
                initialClassName="lp-entity-card-initial"
                context={context}
                streaming={isStreaming}
              />
              <div className="lp-entity-card-titles">
                <div className="lp-inline-popover-title">{entity.name}</div>
                {entity.subtitle ? <div className="lp-entity-card-subtitle">{entity.subtitle}</div> : null}
              </div>
            </div>
            {entity.fields?.length ? (
              <dl className="lp-entity-card-fields">
                {entity.fields.map((field, index) => (
                  <div key={`${field.label}-${index}`} className="lp-entity-card-field">
                    <dt>{field.label}</dt>
                    <dd>{field.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {entity.url && openUrlRawAction ? (
              <div className="lp-inline-popover-actions">
                <SurfaceLink
                  url={entity.url}
                  action={openUrlRawAction}
                  component={component}
                  context={context}
                  actionKey={`${path}/open`}
                  className="lp-inline-popover-open"
                >
                  {zh ? "打开" : "Open"}
                </SurfaceLink>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </span>
  );
}

const roles = new Set(["display", "title", "heading", "body", "caption"]);
const listComponents = new Set(["lp.list", "LPList_Default"]);
/** The bullet characters by nesting depth, the same as Compose and SwiftUI draw. */
const unorderedMarkers = ['"• "', '"◦ "', '"▪ "'] as const;
/** Cell padding on each side, included in a measured width. */
const cellPadding = 8;

function spans(value: unknown): Span[] {
  return Array.isArray(value)
    ? value.filter((span): span is Span => isRecord(span) && typeof span.text === "string" && span.text.length > 0)
    : [];
}

function streaming(component: A2uiComponent): boolean {
  return component.streaming === true;
}

function chinese(context: RenderContext): boolean {
  return isChineseLanguage(surfaceLanguage(context.state?.rendererHints));
}

/** One span: its marks nested innermost-first, a link outermost, `\n` as a line break. */
function SpanNode({ span, path, component, context, open }: {
  span: Span; path: string; component: A2uiComponent; context: RenderContext; open: boolean;
}) {
  if (isRecord(span.cite) && typeof span.cite.sourceId === "string") {
    return (
      <CitePill
        sourceId={span.cite.sourceId}
        fallbackText={span.text}
        path={path}
        component={component}
        context={context}
        blockStreaming={open}
      />
    );
  }
  if (isRecord(span.entity) && typeof span.entity.entityId === "string") {
    return (
      <EntityPill
        entityId={span.entity.entityId}
        fallbackText={span.text}
        path={path}
        component={component}
        context={context}
        blockStreaming={open}
      />
    );
  }
  const lines = span.text.split("\n");
  // A typeset formula is drawn in place of its source; the source stays its accessible name.
  // A formula in a link is underlined like the link's words (`lp-answer-link` below).
  const linked = isRecord(span.action) && isRecord(span.action.functionCall);
  const math = isRecord(span.math) && typeof span.math.tex === "string"
    ? mathElement(span.math.tex, span.math.geometry, context.state?.dataModel, false, linked)
    : null;
  let node: ReactNode = math ?? lines.flatMap((line, index) => (index === 0 ? [line] : [<br key={`br-${index}`} />, line]));
  const marks = new Set(span.marks ?? []);
  if (marks.has("code") && !math) node = <code className="lp-inline-code">{node}</code>;
  if (marks.has("strikethrough")) node = <s>{node}</s>;
  if (marks.has("underline")) node = <u>{node}</u>;
  if (marks.has("italic")) node = <em>{node}</em>;
  if (marks.has("bold")) node = <strong>{node}</strong>;
  const action = span.action;
  if (!isRecord(action) || !isRecord(action.functionCall)) return <>{node}</>;
  const args = isRecord(action.functionCall.args) ? action.functionCall.args : {};
  const rawUrl = typeof args.url === "string" ? args.url : undefined;
  const safeUrl = validLinkUrl(rawUrl);
  if (!safeUrl) return <>{node}</>;
  if (open || surfaceIsStreaming(context.state)) {
    return <span className="lp-answer-link" data-pending-link="true" aria-disabled="true">{node}</span>;
  }
  return renderSurfaceLink({
    url: safeUrl,
    action,
    component,
    context,
    actionKey: path,
    className: "lp-answer-link",
    children: node,
  });
}

function richContent(component: A2uiComponent, context: RenderContext, key: string, base: string): ReactNode[] {
  const open = streaming(component);
  return spans(component[key]).map((span, index) => (
    <SpanNode key={index} span={span} path={`${base}/${index}`} component={component} context={context} open={open} />
  ));
}

const textTones = new Set(["default", "muted", "accent", "info", "positive", "warning", "danger"]);
const textAligns = new Set(["start", "center", "end"]);

export const renderRichText: ComponentRenderer = (component, context) => {
  const role = typeof component.role === "string" && roles.has(component.role) ? component.role : "body";
  const level = typeof component.headingLevel === "number" && component.headingLevel >= 1 && component.headingLevel <= 6
    ? Math.floor(component.headingLevel)
    : null;
  const tone = typeof component.tone === "string" && textTones.has(component.tone) && component.tone !== "default"
    ? component.tone
    : undefined;
  const align = typeof component.align === "string" && textAligns.has(component.align) && component.align !== "start"
    ? component.align
    : undefined;
  const Tag = (level ? `h${level}` : role === "title" ? "h2" : "p") as "p";
  const content = richContent(component, context, "content", "content");
  return withFallback(component, content.length > 0, (
    <Tag
      className={`lp-${role} lp-rich-text`}
      data-tone={tone}
      data-align={align}
      data-streaming={streaming(component) ? "true" : undefined}
    >
      {content}
    </Tag>
  ));
};

function listDepth(context: RenderContext): number {
  return context.ancestors.filter((id) => listComponents.has(context.state.components[id]?.component ?? "")).length;
}

export const renderList: ComponentRenderer = (component, context) => {
  const ordered = component.ordered === true;
  const depth = listDepth(context);
  const items = renderChildren(component, context);
  const style: CSSProperties = { listStyleType: ordered ? "decimal" : unorderedMarkers[Math.min(depth, 2)] };
  const props = { className: "lp-answer-list", "data-depth": depth, style };
  return withFallback(component, items.length > 0, ordered
    ? <ol {...props} start={typeof component.start === "number" ? component.start : undefined}>{items}</ol>
    : <ul {...props}>{items}</ul>);
};

export const renderListItem: ComponentRenderer = (component, context) => {
  const checked = typeof component.checked === "boolean" ? component.checked : null;
  const zh = chinese(context);
  return (
    <li className="lp-answer-list-item" data-task={checked === null ? undefined : "true"}>
      {checked === null ? null : (
        <span
          className="lp-task-mark"
          role="img"
          data-checked={checked ? "true" : "false"}
          aria-label={checked ? (zh ? "已完成" : "Done") : (zh ? "未完成" : "Not done")}
        >
          {checked ? <LucideIcon name="check" size="sm" decorative /> : null}
        </span>
      )}
      <div className="lp-answer-list-item-body">{renderChildren(component, context)}</div>
    </li>
  );
};

type Cell = { content?: unknown; colSpan?: unknown; rowSpan?: unknown; align?: unknown };

function rowsOf(value: unknown): Cell[][] {
  return Array.isArray(value) ? value.filter(Array.isArray).map((row) => row.filter(isRecord) as Cell[]) : [];
}

/** The table's parts: header rows, body rows (`sectionRows` head a section) and footer rows. */
export type TableParts = { header: Cell[][]; body: Cell[][]; sections: number[]; footer: number; columns: number };

export function tableParts(component: A2uiComponent): TableParts {
  const header = rowsOf(component.header);
  const body = rowsOf(component.rows);
  const footer = typeof component.footerRows === "number" && Number.isInteger(component.footerRows) && component.footerRows > 0
    ? Math.min(component.footerRows, body.length)
    : 0;
  const sections = Array.isArray(component.sectionRows)
    ? [...new Set(component.sectionRows.filter((row): row is number =>
      typeof row === "number" && Number.isInteger(row) && row >= 0 && row < body.length - footer))].sort((a, b) => a - b)
    : [];
  const columns = Math.max(Array.isArray(component.columns) ? component.columns.filter(isRecord).length : 0, 1);
  return { header, body, sections, footer, columns };
}

/** Each cell's place in the layout rows (header rows, then body rows); `null` for a cell not drawn. */
export function tablePlacement(parts: TableParts): Array<Array<PlacedCell | null>> {
  return placeTableCells(parts.columns, [...parts.header, ...parts.body],
    tableGroupStarts(parts.header.length, parts.sections, parts.body.length, parts.footer));
}

/**
 * The table's rows as elements: `head` for `<thead>`, `bodies` for one `<tbody>` per section
 * (the rows before the first section in their own), `foot` for `<tfoot>`, and `rows`, every body
 * and footer row by its index in the props. The path of a link names its cell in the props,
 * never its layout column.
 */
export function tableRows(component: A2uiComponent, context: RenderContext): {
  head: ReactNode[]; bodies: ReactNode[][]; foot: ReactNode[]; rows: ReactNode[];
} {
  const parts = tableParts(component);
  const placement = tablePlacement(parts);
  const total = placement.length;
  const columns = Array.isArray(component.columns) ? component.columns.filter(isRecord) : [];
  const align = (cellAlign: unknown, index: number, span: number): CSSProperties["textAlign"] => {
    const value = cellAlign === "start" || cellAlign === "center" || cellAlign === "end"
      ? cellAlign
      : span > 1 ? "start" : columns[index]?.align;
    return value === "center" ? "center" : value === "end" ? "end" : "start";
  };
  const sections = new Set(parts.sections);
  const firstFooter = parts.body.length - parts.footer;
  const cells = (row: Cell[], rowIndex: number, section: "header" | "rows") => {
    const layoutRow = section === "header" ? rowIndex : parts.header.length + rowIndex;
    const sectionRow = section === "rows" && sections.has(rowIndex);
    return row.flatMap((cell, cellIndex) => {
      const place = placement[layoutRow]?.[cellIndex];
      if (!place) return [];
      const style: CSSProperties = { textAlign: align(cell.align, place.column, place.colSpan), paddingInline: cellPadding };
      const content = richContent({ ...component, content: cell.content } as A2uiComponent, context, "content",
        `${section}/${rowIndex}/${cellIndex}/content`);
      // A header cell names its column; a section cell names the rows of its <tbody>.
      const Tag = section === "header" || sectionRow ? "th" : "td";
      return [
        <Tag
          key={cellIndex}
          colSpan={place.colSpan > 1 ? place.colSpan : undefined}
          rowSpan={place.rowSpan > 1 ? place.rowSpan : undefined}
          scope={section === "header" ? "col" : sectionRow ? "rowgroup" : undefined}
          data-last-row={place.row + place.rowSpan === total ? "true" : undefined}
          style={style}
        >
          <span className="lp-table-cell-content">{content}</span>
        </Tag>,
      ];
    });
  };
  const head = parts.header.map((row, index) => <tr key={index}>{cells(row, index, "header")}</tr>);
  const rows = parts.body.map((row, index) => (
    <tr key={index} className={sections.has(index) ? "lp-table-section" : index >= firstFooter ? "lp-table-footer" : undefined}>
      {cells(row, index, "rows")}
    </tr>
  ));
  const bodies: ReactNode[][] = [];
  rows.slice(0, firstFooter).forEach((row, index) => {
    if (index === 0 || sections.has(index)) bodies.push([]);
    bodies[bodies.length - 1].push(row);
  });
  return { head, bodies, foot: rows.slice(firstFooter), rows };
}

function TableBlock({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const tableRef = useRef<HTMLTableElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [widths, setWidths] = useState<number[] | null>(null);
  const parts = tableParts(component);
  const signature = JSON.stringify([component.columns, component.header, component.rows, component.sectionRows, component.footerRows]);

  useLayoutEffect(() => {
    const table = tableRef.current;
    const shell = shellRef.current;
    if (!table || !shell) return;
    const groupStarts = tableGroupStarts(parts.header.length, parts.sections, parts.body.length, parts.footer);
    const measure = () => {
      // Measure every cell on one line, then lay the columns out with the shared rule. The
      // rows are drawn already placed, so their spans are the placed ones.
      table.dataset.measuring = "true";
      const measured: MeasuredCell[][] = [...table.querySelectorAll("tr")].map((row) =>
        [...row.querySelectorAll<HTMLElement>("th, td")].map((cell) => {
          const inner = cell.querySelector<HTMLElement>(".lp-table-cell-content");
          return {
            width: (inner?.scrollWidth ?? 0) + cellPadding * 2,
            colSpan: Number(cell.getAttribute("colspan") ?? 1),
            rowSpan: Number(cell.getAttribute("rowspan") ?? 1),
          };
        }));
      delete table.dataset.measuring;
      setWidths(layoutTableColumns(shell.clientWidth, parts.columns, measured, groupStarts).columnWidths);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(shell);
    return () => observer.disconnect();
  }, [signature, parts.columns]);

  const total = widths?.reduce((sum, width) => sum + width, 0);
  const { head, bodies, foot } = tableRows(component, context);
  return (
    <div ref={shellRef} className="lp-table-shell" data-streaming={streaming(component) ? "true" : undefined}>
      <table ref={tableRef} className="lp-table" style={widths ? { width: total, tableLayout: "fixed" } : undefined}>
        {widths ? <colgroup>{widths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup> : null}
        {head.length ? <thead>{head}</thead> : null}
        {bodies.map((rows, index) => <tbody key={index}>{rows}</tbody>)}
        {foot.length ? <tfoot>{foot}</tfoot> : null}
      </table>
    </div>
  );
}

export const renderTable: ComponentRenderer = (component, context) =>
  withFallback(component, rowsOf(component.rows).length > 0, <TableBlock component={component} context={context} />);

const tokenKinds = new Set(["keyword", "string", "number", "comment", "function", "type", "variable", "operator", "punctuation", "plain"]);

/** The code as elements: one span per token, or the plain text while streaming or when tokens do not spell it. */
export function codeBody(component: A2uiComponent): ReactNode {
  const code = typeof component.code === "string" ? component.code : "";
  const tokens = !streaming(component) && Array.isArray(component.tokens)
    ? component.tokens.filter((token): token is { text: string; kind: string } => isRecord(token) && typeof token.text === "string")
    : null;
  const usable = tokens && tokens.map((token) => token.text).join("") === code ? tokens : null;
  return usable
    ? usable.map((token, index) => <span key={index} className={`lp-token-${tokenKinds.has(token.kind) ? token.kind : "plain"}`}>{token.text}</span>)
    : code;
}

function CodeBlock({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const code = typeof component.code === "string" ? component.code : "";
  const language = typeof component.language === "string" ? component.language : null;
  const [copied, setCopied] = useState(false);
  const zh = chinese(context);
  return (
    <figure className="lp-code-block" data-streaming={streaming(component) ? "true" : undefined}>
      <div className="lp-code-header">
        {language ? <span className="lp-code-language">{language}</span> : <span />}
        <button
          type="button"
          className="lp-code-copy"
          aria-label={copied ? (zh ? "已复制代码" : "Code copied") : (zh ? "复制代码" : "Copy code")}
          onClick={() => {
            void globalThis.navigator?.clipboard?.writeText(code).then(() => setCopied(true), () => setCopied(false));
          }}
        >
          <LucideIcon name={copied ? "check" : "copy"} size="sm" decorative />
        </button>
      </div>
      <pre className="lp-code-body"><code>{codeBody(component)}</code></pre>
    </figure>
  );
}

export const renderCodeBlock: ComponentRenderer = (component, context) =>
  withFallback(component, typeof component.code === "string" && component.code.length > 0, <CodeBlock component={component} context={context} />);

export const renderBlockquote: ComponentRenderer = (component, context) => {
  const children = renderChildren(component, context);
  return withFallback(component, children.length > 0, (
    <blockquote className="lp-blockquote">{children}</blockquote>
  ));
};

export const renderMath: ComponentRenderer = (component, context) => {
  const tex = typeof component.tex === "string" ? component.tex : "";
  // The outlines the server typeset, or the TeX source when there are none (a Markdown answer, a
  // formula it could not typeset) or they cannot be drawn.
  const drawn = tex ? mathElement(tex, component.geometry, context.state?.dataModel, true) : null;
  if (drawn) return <div className="lp-math" data-typeset="true">{drawn}</div>;
  return withFallback(component, tex.length > 0, (
    <div className="lp-math" role="math" aria-label={tex}>
      <code>{tex}</code>
    </div>
  ));
};

/** Maximum inline Aegis blocks admitted per answer; additional blocks degrade to fallback text. */
export const MAX_ANSWER_AEGIS_BLOCKS = 3;

/** Stable per-rendered-instance key so repeated or shared templates count each rendered slot separately. */
export function aegisInstanceKey(componentId: string, renderPath?: string | null): string {
  return renderPath ? `${renderPath}:${componentId}` : componentId;
}

export const renderAegisBlock: ComponentRenderer = (component, context) => {
  const artifact = isRecord(component.artifact) ? component.artifact : null;
  const artifactFallback = artifact && isRecord(artifact.fallback) && typeof artifact.fallback.text === "string"
    ? artifact.fallback.text
    : null;
  const fallbackText = readFallback(component)?.text ?? artifactFallback ?? "Interactive block unavailable.";
  const title = validDisplayText(component.title, 120);
  const open = component.chrome === "none";
  const instanceKey = aegisInstanceKey(component.id, context.renderPath ?? "root");
  const admitted = context.admittedAegisBlockIds?.has(instanceKey) ?? true;
  let content: ReactNode;
  if (surfaceIsStreaming(context.state)) {
    content = (
      <div className="lp-aegis-block-placeholder" data-aegis-state="streaming" aria-busy="true" role="status">
        {chinese(context) ? "正在准备交互内容…" : "Preparing interactive block…"}
      </div>
    );
  } else if (!artifact || !admitted || !context.renderAegisBlock) {
    content = <p className="lp-body a2ui-fallback-text" data-aegis-state="fallback">{fallbackText}</p>;
  } else {
    const maxHeight = typeof component.maxHeight === "number" && Number.isFinite(component.maxHeight)
      ? component.maxHeight
      : undefined;
    content = context.renderAegisBlock({ componentId: component.id, artifact, fallbackText, maxHeight });
  }
  if (!title && !open) return content;
  return (
    <div className="lp-aegis-block-frame" data-chrome={open ? "none" : "default"}>
      {title && <h3 className="lp-aegis-block-title">{title}</h3>}
      {content}
    </div>
  );
};
