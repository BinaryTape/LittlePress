import type { CSSProperties, ReactNode } from "react";
import { calculationMessage, isCalculationCall, isCalculationFailure } from "../controls/calculations.ts";
import { amountsUnavailable, fieldCopy, isChineseLanguage, surfaceLanguage } from "../controls/fieldMessages.ts";
import {
  isChildTemplate,
  isRecord,
  type A2uiComponent,
  type A2uiJsonObject,
} from "./messages.ts";
import {
  readBindingPointer,
  resolveBoolean,
  resolveRecordList,
  resolveString,
  resolveValue,
  resolvedString,
} from "./binding.ts";
import { chartRowText } from "./chartRows.ts";
import { componentAnchorId } from "../report/locate.ts";
import { surfaceIsStreaming } from "../controls/actionDispatch.ts";
import { validDisplayText, validImageUrl, validLinkUrl, validStableId } from "../answer/hostValues.ts";
import { LucideIcon, isLucideIconName, type LucideIconName, type LucideIconTone } from "./LucideIcon.tsx";
import { CoreMedia, readMediaValue, type CoreMediaValue } from "./CoreMedia.tsx";
import { Carousel } from "./Carousel.tsx";
import { ImageAction, ImagePreview } from "./ImagePreview.tsx";
import { useSurfaceImage } from "./useSurfaceImage.ts";
import {
  actionHandler,
  childContext,
  readFallback,
  resolveAction,
  type ComponentRenderer,
  type RenderContext,
} from "./context.ts";
import { RenderComponent } from "./registry.tsx";

/** The surface language, tolerating the partial contexts some renderers are tested with. */
export function surfaceLocale(context: RenderContext): unknown {
  return surfaceLanguage(context.state?.rendererHints);
}

export function text(component: A2uiComponent, key: string, context: RenderContext): string | null {
  const value = resolveValue(component[key], context.binding, context.valueFunctions);
  return isCalculationFailure(value) ? calculationMessage(value, surfaceLocale(context)) : resolvedString(value);
}

export function calculationAttributes(
  component: A2uiComponent,
  expression: unknown,
  value: string | null,
  label: string | null,
  context: RenderContext,
  failureMessage?: string,
) {
  if (!isCalculationCall(expression) || !value) return {};
  return {
    "data-calculation-identity": JSON.stringify([context.ancestors, component.id, context.itemId ?? context.binding.itemPointer]),
    // Amounts that fail together share one phrase, so a live region reports the state once
    // instead of repeating it for every dependent amount.
    "data-calculation-announcement": failureMessage ?? [label, value].filter(Boolean).join(": "),
  };
}

export function numberValue(component: A2uiComponent, key: string, context: RenderContext): number | null {
  const value = resolveValue(component[key], context.binding, context.valueFunctions);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function records(component: A2uiComponent, key: string, context: RenderContext): A2uiJsonObject[] {
  return resolveRecordList(component[key], context.binding, context.valueFunctions);
}

export function accessibilityLabel(component: A2uiComponent, context: RenderContext): string | undefined {
  return resolveString(component.accessibility?.label, context.binding, context.valueFunctions) ?? undefined;
}

export function intentClass(value: unknown): string {
  return value === "accent" || value === "ghost" || value === "danger" ? value : "";
}

export function EmptyComponent({ component }: { component: A2uiComponent }) {
  return (
    <div className="a2ui-empty" data-a2ui-component={component.component}>
      <p className="lp-kicker default">No bound content</p>
      <p className="lp-caption">{component.component}</p>
    </div>
  );
}

export function withFallback(component: A2uiComponent, hasContent: boolean, node: ReactNode): ReactNode {
  if (hasContent) return node;
  const fallback = readFallback(component);
  if (fallback?.strategy === "hide") return null;
  if (fallback?.strategy === "replace_with_text") {
    return <p className="lp-body a2ui-fallback-text">{fallback.text ?? "Content unavailable."}</p>;
  }
  return fallback?.strategy === "render_degraded" ? node : <EmptyComponent component={component} />;
}

/** One child to draw: a written id, or one row of the array a `{componentId, path}` template repeats over. */
type ChildItem = { key: string; id: string; context: RenderContext };

function childItems(component: A2uiComponent, context: RenderContext): ChildItem[] {
  const children = component.children;
  if (Array.isArray(children)) {
    return children
      .filter((id): id is string => typeof id === "string")
      .map((id, index) => ({ key: id, id, context: childContext(context, component.id, undefined, index) }));
  }
  if (!isChildTemplate(children)) return [];

  const resolved = resolveValue(children, context.binding, context.valueFunctions);
  const list = Array.isArray(resolved)
    ? resolved
    : resolveRecordList({ path: children.path }, context.binding, context.valueFunctions);
  const basePointer = readBindingPointer({ path: children.path }, context.binding);
  const template = context.state.components[children.componentId];
  // A list row keeps its own layout; any other repeated template is a composed row.
  const composedRow = Boolean(template) && !listRowComponents.has(template.component);
  return list.map((_entry, index) => {
    const itemPointer = basePointer ? `${basePointer}/${index}` : null;
    const repeatedContext = {
      ...childContext(context, component.id, itemPointer, index),
      composedRow,
      composedRowRoot: composedRow ? children.componentId : undefined,
    };
    const itemId = template
      ? resolveValue(template.itemId, repeatedContext.binding, repeatedContext.valueFunctions)
      : null;
    repeatedContext.itemId = typeof itemId === "string" && itemId.trim() ? itemId : undefined;
    return {
      key: `${children.componentId}-${repeatedContext.itemId ?? index}`,
      id: children.componentId,
      context: repeatedContext,
    };
  });
}

/** Whether a child's `visible` is false, read against its own row when a template repeats it. */
function isHiddenChild({ id, context }: ChildItem): boolean {
  const visible = context.state.components[id]?.visible;
  return visible !== undefined && resolveBoolean(visible, context.binding, context.valueFunctions) === false;
}

function renderChild({ key, id, context }: ChildItem): ReactNode {
  return <RenderComponent key={key} componentId={id} context={context} />;
}

export function renderChildren(component: A2uiComponent, context: RenderContext): ReactNode[] {
  return childItems(component, context).map(renderChild);
}

// Composed list rows (`docs/architecture/renderer-visual-contract.md`). In a horizontal stack of a
// composed row, these share the spare width and wrap; every other child keeps its own width.
const listRowComponents = new Set(["lp.list-row", "LPListRow_Default"]);
const stackComponents = new Set(["lp.stack", "LPStack_Default"]);
const flexibleRowComponents = new Set([
  ...stackComponents, "lp.text", "LPText_Default", "lp.meta-row", "LPMetaRow_Default",
  "lp.kicker", "LPKicker_Default", "lp.progress", "LPProgress_Default",
]);

function composedRowLayout(component: A2uiComponent, context: RenderContext, axis: string | null) {
  const children = component.children;
  const template = isChildTemplate(children) ? context.state.components[children.componentId] : undefined;
  // Plain composed rows are separated by the surface's item dividers; cards carry their own frame.
  const dividers = Boolean(template) && stackComponents.has(template!.component)
    && context.state.rendererHints?.itemDividers !== "none";
  const kinds = context.composedRow === true && axis === "horizontal" && component.wrap !== true && Array.isArray(children)
    ? children.filter((id): id is string => typeof id === "string").map(id => flexibleRowComponents.has(context.state.components[id]?.component ?? ""))
    : [];
  // R2: text shares the width with fixed parts. R2b: a row of text parts alone flows and wraps
  // like text, so a short "Gion · 4.6" line is never split in halves and broken mid-word.
  const split = kinds.includes(true) && kinds.includes(false);
  const flow = kinds.length > 0 && kinds.every(Boolean);
  return { dividers, split, flow };
}

/**
 * R8: a horizontal stack of a composed row that holds the item's title (a heading or title text)
 * beside a stat is a title row ("Cedar Lantern House ...... 148 USD"). Its stats draw on one line
 * at the title's size, so the row stays one line tall instead of opening a gap under the name.
 */
const textComponents = new Set(["lp.text", "LPText_Default"]);
const statComponents = new Set(["lp.stat", "LPStat_Default"]);
const titleRoles = new Set(["heading", "title"]);

function isTitleRow(component: A2uiComponent, context: RenderContext, axis: string | null) {
  if (context.composedRow !== true || axis !== "horizontal" || !Array.isArray(component.children)) return false;
  const children = component.children
    .filter((id): id is string => typeof id === "string")
    .map((id) => context.state.components[id])
    .filter((child): child is A2uiComponent => Boolean(child));
  return children.some((child) => textComponents.has(child.component) && titleRoles.has(String(child.role)))
    && children.some((child) => statComponents.has(child.component));
}

/**
 * R7: the outermost component of a composed row that carries `tapAction` is one button for its
 * item. Its name is the row's own text, so no label overrides it; Enter and Space activate it.
 * Anywhere else a `tapAction` on a stack or card is ignored.
 */
function rowTap(component: A2uiComponent, context: RenderContext) {
  if (!context.composedRow || context.composedRowRoot !== component.id || !isRecord(component.tapAction)) return null;
  const activate = actionHandler(component.tapAction, component, context);
  const disabled = !activate || activate.disabled === true;
  const pending = activate?.pending === true;
  return {
    props: {
      role: "button",
      tabIndex: 0,
      "data-row-tap": "true",
      "aria-disabled": disabled ? true : undefined,
      "aria-busy": pending ? true : undefined,
      onClick: disabled ? undefined : () => activate?.(),
      onKeyDown: (event: { key: string; preventDefault(): void }) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        // Space would otherwise scroll the page.
        event.preventDefault();
        if (!disabled) activate?.();
      },
    },
    trailing: (
      <span className="lp-row-tap-trailing" aria-hidden="true">
        <LucideIcon name={pending ? "loader-circle" : "chevron-right"} size="sm" />
      </span>
    ),
  };
}

const buttonComponents = new Set(["lp.button", "LPButton_Default", "lp.download", "LPDownload_Default"]);

/**
 * A row of buttons: a horizontal stack whose visible children are all buttons. In a narrow widget
 * they stack at full width (`lp-surface` container query in `renderer.css`). A composed list row
 * keeps one layout at every width, and a button group inside another row leaves that row as it is.
 */
function isButtonRow(component: A2uiComponent, context: RenderContext, axis: string | null): boolean {
  if (axis !== "horizontal" || context.composedRow === true) return false;
  const nested = (context.ancestors ?? []).some((id) => {
    const ancestor = context.state.components[id];
    return id !== component.id && ancestor !== undefined && stackComponents.has(ancestor.component) && ancestor.axis === "horizontal";
  });
  if (nested) return false;
  const shown = childItems(component, context).filter((item) => !isHiddenChild(item));
  return shown.length > 0 && shown.every((item) => buttonComponents.has(context.state.components[item.id]?.component ?? ""));
}

const stackPaddings = new Set(["none", "sm", "md", "lg"]);
const stackBackgrounds = new Set(["none", "surface", "muted", "accent", "info", "positive", "warning", "danger"]);
const stackBorders = new Set(["none", "subtle", "strong"]);
const radiusTokens = new Set(["none", "sm", "md", "lg", "full"]);
const cardVariants = new Set(["flat", "outline", "elevated"]);
const cardTones = new Set(["tonal", "accent", "info", "positive", "warning", "danger"]);
const textTones = new Set(["default", "muted", "accent", "info", "positive", "warning", "danger"]);
const textAligns = new Set(["start", "center", "end"]);
const chipVariants = new Set(["soft", "solid", "outline"]);
const chipSizes = new Set(["sm", "md"]);
const buttonSizes = new Set(["sm", "md", "lg"]);
const dividerSpacings = new Set(["sm", "md", "lg"]);

export const renderStack: ComponentRenderer = (component, context) => {
  const axis = component.axis === "horizontal" ? "horizontal" : component.axis === "vertical" ? "vertical" : null;
  const row = composedRowLayout(component, context, axis);
  const tap = rowTap(component, context);
  const padding = typeof component.padding === "string" && stackPaddings.has(component.padding) ? component.padding : undefined;
  const background = typeof component.background === "string" && stackBackgrounds.has(component.background) && component.background !== "none"
    ? component.background : undefined;
  const border = typeof component.border === "string" && stackBorders.has(component.border) && component.border !== "none"
    ? component.border : undefined;
  const radius = typeof component.radius === "string" && radiusTokens.has(component.radius) ? component.radius : undefined;
  return (
    <div
      {...tap?.props}
      className="lp-stack"
      data-rhythm={typeof component.rhythm === "string" ? component.rhythm : "editorial"}
      data-axis={axis ?? undefined}
      data-gap={typeof component.gap === "string" ? component.gap : undefined}
      data-align={typeof component.align === "string" ? component.align : undefined}
      data-justify={typeof component.justify === "string" ? component.justify : undefined}
      data-wrap={axis ? String(component.wrap === true) : undefined}
      data-padding={padding}
      data-background={background}
      data-border={border}
      data-radius={radius}
      data-composed-row={context.composedRow ? "true" : undefined}
      data-button-row={isButtonRow(component, context, axis) ? "true" : undefined}
      data-row-split={row.split ? "true" : undefined}
      data-row-flow={row.flow ? "true" : undefined}
      data-row-dividers={row.dividers ? "true" : undefined}
      data-title-row={isTitleRow(component, context, axis) ? "true" : undefined}
      aria-label={tap ? undefined : accessibilityLabel(component, context)}
    >
      {renderChildren(component, context)}
      {tap?.trailing}
    </div>
  );
};

export const renderCard: ComponentRenderer = (component, context) => {
  const tone = typeof component.tone === "string" && cardTones.has(component.tone) ? component.tone : "default";
  const padding = component.padding === "compact" || component.padding === "spacious" ? component.padding : "standard";
  const variant = typeof component.variant === "string" && cardVariants.has(component.variant) ? component.variant : undefined;
  const radius = typeof component.radius === "string" && radiusTokens.has(component.radius) ? component.radius : undefined;
  const tap = rowTap(component, context);
  return (
    <section
      {...tap?.props}
      className={`lp-card lp-container-card ${tone}`.trim()}
      data-padding={padding}
      data-variant={variant}
      data-radius={radius}
      aria-label={tap ? undefined : accessibilityLabel(component, context)}
    >
      {renderChildren(component, context)}
      {tap?.trailing}
    </section>
  );
};

/**
 * The columns and rows each of a grid's `count` cells spans: 1 to 4 each, no wider than the grid.
 * Entry i of `itemSpans` is for cell i, whether the cells are written ids or repeated rows; a
 * cell without an entry spans one column and one row.
 */
export function gridItemSpans(component: A2uiComponent, columns: number, count: number): { columns: number; rows: number }[] {
  const spans = Array.isArray(component.itemSpans) ? component.itemSpans : [];
  const read = (value: unknown, most: number) =>
    typeof value === "number" && Number.isInteger(value) ? Math.min(Math.max(value, 1), most) : 1;
  return Array.from({ length: count }, (_cell, index) => {
    const span = isRecord(spans[index]) ? spans[index] : {};
    return { columns: read(span.columns, columns), rows: read(span.rows, 4) };
  });
}

export const renderGrid: ComponentRenderer = (component, context) => {
  const columns = typeof component.columns === "number" && Number.isInteger(component.columns)
    ? Math.min(Math.max(component.columns, 1), 4) : 2;
  const items = childItems(component, context);
  const spans = gridItemSpans(component, columns, items.length);
  const spanned = spans.some((span) => span.columns > 1 || span.rows > 1);
  return (
    <div
      className="lp-grid"
      data-columns={columns}
      data-gap={typeof component.gap === "string" ? component.gap : "sm"}
      data-min-item-width={typeof component.minItemWidth === "string" ? component.minItemWidth : "medium"}
      data-spans={spanned ? "true" : undefined}
      aria-label={accessibilityLabel(component, context)}
    >
      {items.map((item, index) => {
        const span = spans[index];
        // A spanning cell is wrapped so the grid can place it; a hidden one takes no cell at all.
        if ((span.columns === 1 && span.rows === 1) || isHiddenChild(item)) return renderChild(item);
        return (
          <div key={item.key} className="lp-grid-item" data-column-span={span.columns} data-row-span={span.rows}>
            {renderChild(item)}
          </div>
        );
      })}
    </div>
  );
};

const flowAspectRatios = new Set(["square", "portrait", "wide", "feature"]);

/** A masonry (LPFlow_Default): CSS multi-column layout fills each column in `children` order and
 *  balances their heights, the rule Compose and SwiftUI compute; every item is wrapped so it never
 *  breaks across columns. A full-width item spans every column. */
export const renderFlow: ComponentRenderer = (component, context) => {
  const columns = typeof component.columns === "number" && Number.isInteger(component.columns)
    ? Math.min(Math.max(component.columns, 1), 4) : 2;
  const layouts = Array.isArray(component.itemLayouts) ? component.itemLayouts : [];
  const children = renderChildren(component, context);
  const items = (Array.isArray(component.children) ? component.children : [])
    .map((id, index) => ({ id, layout: isRecord(layouts[index]) ? layouts[index] : {} }))
    .filter((item): item is { id: string; layout: A2uiJsonObject } => typeof item.id === "string");
  return (
    <div
      className="lp-flow"
      data-columns={columns}
      data-gap={typeof component.gap === "string" ? component.gap : "sm"}
      data-min-item-width={typeof component.minItemWidth === "string" ? component.minItemWidth : "medium"}
      aria-label={accessibilityLabel(component, context)}
    >
      {items.map(({ id, layout }, index) => {
        const child = context.state.components[id];
        if (child?.visible !== undefined && resolveBoolean(child.visible, context.binding, context.valueFunctions) === false) return null;
        const ratio = typeof layout.aspectRatio === "string" && flowAspectRatios.has(layout.aspectRatio) ? layout.aspectRatio : undefined;
        return (
          <div key={id} className="lp-flow-item" data-full-width={layout.fullWidth === true ? "true" : undefined} data-aspect-ratio={ratio}>
            {children[index]}
          </div>
        );
      })}
    </div>
  );
};

export const renderText: ComponentRenderer = (component, context) => {
  const value = text(component, "text", context) ?? text(component, "value", context);
  const role = typeof component.role === "string" ? component.role : "body";
  const tone = typeof component.tone === "string" && textTones.has(component.tone) && component.tone !== "default"
    ? component.tone : undefined;
  const align = typeof component.align === "string" && textAligns.has(component.align) && component.align !== "start"
    ? component.align : undefined;
  const Tag = role === "title" || role === "headline" ? "h2" : "p";
  // Headings drawn once get a surface-scoped id so a Host can locate them.
  const id = Tag === "h2" && context.anchorPrefix ? componentAnchorId(context.anchorPrefix, component.id) : undefined;
  return withFallback(component, Boolean(value), (
    <Tag id={id} className={`lp-${role}`} data-tone={tone} data-align={align} {...calculationAttributes(component, component.text ?? component.value, value, text(component, "label", context), context)}>
      {value}
    </Tag>
  ));
};

export const renderKicker: ComponentRenderer = (component, context) => {
  const value = text(component, "text", context) ?? text(component, "label", context);
  return withFallback(component, Boolean(value), <p className={`lp-kicker ${component.tone === "default" ? "default" : ""}`.trim()}>{value}</p>);
};

/** The tones a chip draws. Any other resolved value, written out or bound, draws `default`. */
const chipTones: ReadonlySet<string> = new Set(["default", "accent", "info", "positive", "warning", "danger"]);
/** The tones an icon draws. Any other resolved value draws `default`. */
const iconTones: ReadonlySet<string> = new Set(["default", "muted", "accent", "info", "positive", "warning", "danger"]);
/**
 * The icon a status chip draws when its author named none. It follows the resolved tone, so a
 * bound tone's icon changes with a data refresh; Compose and SwiftUI draw the same pairs
 * (`contracts/fixtures/renderer/status-tone.json`).
 */
const chipDefaultIcons: Readonly<Record<string, LucideIconName>> = {
  info: "info", positive: "circle-check", warning: "triangle-alert", danger: "circle-x",
};

export const renderIcon: ComponentRenderer = (component, context) => {
  const name = text(component, "name", context);
  const label = text(component, "label", context) ?? undefined;
  const decorative = resolveBoolean(component.decorative, context.binding, context.valueFunctions) ?? !label;
  const tone = text(component, "tone", context);
  return withFallback(
    component,
    isLucideIconName(name) || (!decorative && Boolean(label)),
    <LucideIcon
      name={name}
      size={component.size === "sm" || component.size === "lg" ? component.size : "md"}
      tone={tone !== null && iconTones.has(tone) ? tone as LucideIconTone : "default"}
      label={label}
      decorative={decorative}
    />,
  );
};

export const renderMetaRow: ComponentRenderer = (component, context) => {
  const value = text(component, "text", context) ?? text(component, "value", context);
  const icon = text(component, "leadingIcon", context);
  return withFallback(component, Boolean(value), (
    <p className="lp-meta-row">
      {isLucideIconName(icon) ? <LucideIcon name={icon} size="sm" tone="muted" /> : null}
      <span className="lp-meta">{value}</span>
    </p>
  ));
};

export const renderImage: ComponentRenderer = (component, context) => {
  const media = readMediaValue(resolveValue(component.media ?? component.source ?? component.url, context.binding, context.valueFunctions));
  if (media && !media.alt) media.alt = text(component, "alt", context) ?? undefined;
  const caption = text(component, "caption", context);
  const locked = surfaceIsStreaming(context.state);
  const drawn = media ? <CoreMedia media={media} ratio={component.ratio as never} context={context} streaming={locked} /> : null;
  // A tap opens the renderer's preview (`preview`) or runs `tapAction`; nothing while the answer streams.
  const alt = media?.alt ?? "";
  const image = drawn && isRecord(component.tapAction)
    ? <ImageAction alt={alt} caption={caption} activate={actionHandler(component.tapAction, component, context)} locked={locked}>{drawn}</ImageAction>
    : drawn && component.preview === true
      ? <ImagePreview url={media?.url} alt={alt} caption={caption} locked={locked} context={context} media={media ?? undefined} ratio={component.ratio as never}>{drawn}</ImagePreview>
      : drawn;
  // `caption` sits under the image in the caption role, as `lp.media-frame` draws its title.
  return withFallback(component, Boolean(media), image && caption
    ? <figure className="lp-figure">{image}<figcaption className="lp-caption">{caption}</figcaption></figure>
    : image);
};

export const renderChip: ComponentRenderer = (component, context) => {
  const label = text(component, "label", context);
  const resolvedTone = text(component, "tone", context);
  const tone = resolvedTone !== null && chipTones.has(resolvedTone) ? resolvedTone : "default";
  const variant = typeof component.variant === "string" && chipVariants.has(component.variant) && component.variant !== "soft"
    ? component.variant : undefined;
  const size = typeof component.size === "string" && chipSizes.has(component.size) && component.size !== "md"
    ? component.size : undefined;
  const icon = text(component, "leadingIcon", context) ?? chipDefaultIcons[tone] ?? null;
  return withFallback(component, Boolean(label), (
    <span className={`lp-pill lp-chip ${tone}`} data-variant={variant} data-size={size}>
      {isLucideIconName(icon) ? <LucideIcon name={icon} size="sm" /> : null}
      <span>{label}</span>
    </span>
  ));
};

export const renderButton: ComponentRenderer = (component, context) => {
  const label = text(component, "label", context);
  const activate = actionHandler(component.action ?? component.tapAction, component, context);
  const explicitDisabled = resolveBoolean(component.disabled, context.binding, context.valueFunctions) === true;
  const streaming = surfaceIsStreaming(context.state);
  const isDisabled = !activate || activate.disabled === true || explicitDisabled || streaming;
  const size = typeof component.size === "string" && buttonSizes.has(component.size) && component.size !== "md"
    ? component.size : undefined;
  const fullWidth = component.fullWidth === true ? "true" : undefined;
  const icon = text(component, "leadingIcon", context);
  // `trailingIcon` is declared alongside `leadingIcon`; Compose and SwiftUI draw both.
  const trailing = text(component, "trailingIcon", context);
  // In a composed row, `accessibility.description` (A2UI common property) is read after the
  // label, so a button repeated in every row says which item it acts on: "View, Hanami Machiya Inn".
  const description = context.composedRow
    ? resolveString(component.accessibility?.description, context.binding, context.valueFunctions)
    : null;
  return withFallback(component, Boolean(label), (
    <button
      type="button"
      className={`lp-btn ${intentClass(component.intent)}`.trim()}
      data-size={size}
      data-full-width={fullWidth}
      onClick={isDisabled ? undefined : activate}
      aria-disabled={isDisabled || undefined}
      aria-busy={activate?.pending}
      disabled={isDisabled}
    >
      {isLucideIconName(icon) ? <LucideIcon name={icon} size="sm" /> : null}
      <span>{label}</span>
      {description ? <span className="lp-visually-hidden">, {description}</span> : null}
      {isLucideIconName(trailing) ? <LucideIcon name={trailing} size="sm" /> : null}
    </button>
  ));
};

/** `lp.pager` draws a carousel (`Carousel.tsx`); a hidden child is not one of its items. */
export const renderPager: ComponentRenderer = (component, context) => {
  // Every row of a bound list is an item: the limit of 12 is for written ids only.
  const items = childItems(component, context)
    .filter((item) => !isHiddenChild(item))
    .map((item) => ({ key: item.key, node: renderChild(item) }));
  const label = text(component, "label", context) ?? accessibilityLabel(component, context);
  return withFallback(component, items.length > 0, (
    <Carousel items={items} label={label ?? undefined} gap={component.gap} visibleItems={component.visibleItems}
      showArrows={component.showArrows} locked={surfaceIsStreaming(context.state)} />
  ));
};

export const renderListRow: ComponentRenderer = (component, context) => {
  const title = text(component, "title", context) ?? text(component, "label", context);
  const subtitle = text(component, "subtitle", context) ?? text(component, "detail", context);
  // `lp.list-row` declares no `value`; Web no longer reads one, as Compose and SwiftUI never did.
  // `leadingIcon` is declared on lp.list-row in the base catalog; dropping it
  // silently left Web without the icon that Compose and SwiftUI both drew.
  const icon = text(component, "leadingIcon", context);
  const tap = actionHandler(component.tapAction ?? component.action, component, context);
  // The icon is a sibling of the copy, not a grid cell inside it: `.lp-row-main`
  // is a two-column grid, and `.lp-row-leading` is what the inset divider offset
  // keys on.
  const leading = isLucideIconName(icon)
    ? <span className="lp-row-leading"><LucideIcon name={icon} size="sm" tone="muted" /></span>
    : null;
  const body = (
    <span className={`lp-row-main ${tap ? "is-actionable" : ""}`.trim()}>
      <span className="lp-row-copy">
        {title ? <span className="lp-body">{title}</span> : null}
        {subtitle ? <span className="lp-caption">{subtitle}</span> : null}
      </span>
    </span>
  );
  // A row that does something says so at its end, and while its action runs the chevron turns into
  // a spinner, as Compose and SwiftUI draw it.
  const trailing = tap
    ? <span className="lp-row-trailing">{tap.pending
      ? <LucideIcon name="loader-circle" size="sm" tone="muted" className="lp-row-spinner" />
      : <LucideIcon name="chevron-right" size="sm" tone="muted" />}</span>
    : null;
  return withFallback(component, Boolean(title || subtitle), tap
    ? <button type="button" className="lp-row" onClick={tap.disabled ? undefined : tap} aria-disabled={tap.disabled || undefined} aria-busy={tap.pending || undefined}>{leading}{body}{trailing}</button>
    : <div className="lp-row">{leading}{body}</div>);
};

export const renderDivider: ComponentRenderer = (component) => {
  const spacing = typeof component.spacing === "string" && dividerSpacings.has(component.spacing)
    ? component.spacing : undefined;
  return <hr className={`lp-rule ${component.emphasis === "strong" ? "strong" : ""}`.trim()} data-spacing={spacing} />;
};

/** One space between a stat's value and its unit ("148 USD"), none before a symbol unit ("45%"). */
const symbolUnit = /^[%‰°×′″]/;
const unitGap = (unit: string) => (symbolUnit.test(unit) ? null : " ");

export const renderStat: ComponentRenderer = (component, context) => {
  const resolved = resolveValue(component.value, context.binding, context.valueFunctions);
  const invalid = isCalculationFailure(resolved);
  const label = text(component, "label", context) ?? text(component, "caption", context);
  const unit = invalid ? null : text(component, "unit", context);
  // A failed amount keeps its place with a neutral marker. Field errors stay at
  // their controls; the surface summarizes other runtime reasons once.
  const value = invalid ? "—" : resolvedString(resolved);
  const unavailable = fieldCopy(surfaceLocale(context)).unavailable;
  // Field validation already explains invalid drafts. Pure runtime failures have no
  // field error, so the surface shows their distinct reasons once and announces them.
  const fieldExplained = invalid && resolved.code === "invalid_input" && Boolean(resolved.message);
  const reason = invalid && !fieldExplained ? calculationMessage(resolved, surfaceLocale(context)) : undefined;
  const announcement = invalid ? reason ?? amountsUnavailable(surfaceLocale(context)) : undefined;
  return withFallback(component, Boolean(value), (
    <div className="lp-stat" {...calculationAttributes(component, component.value, value, label, context, announcement)} data-calculation-failure={reason} data-calculation-error={invalid ? "true" : undefined} role="group" aria-label={[label, invalid ? unavailable : value, unit].filter(Boolean).join(" ")}>
      <p>{invalid ? value : <strong>{value}</strong>}{unit ? <>{unitGap(unit)}<span>{unit}</span></> : null}</p>
      {label ? <p className="lp-caption">{label}</p> : null}
    </div>
  ));
};

export const renderProgress: ComponentRenderer = (component, context) => {
  const value = numberValue(component, "value", context) ?? numberValue(component, "current", context) ?? 0;
  const max = Math.max(1, numberValue(component, "max", context) ?? numberValue(component, "total", context) ?? 100);
  const label = text(component, "label", context) ?? "Progress";
  const clamped = Math.max(0, Math.min(value, max));
  const valueText = `${progressPercent(clamped, max)}%`;
  // Both variants show the label and the value. `bar` puts the value at the end of the
  // label line; `compact` gives the label its own line and puts the value at the end of
  // the track, so a long label never squeezes it. Compose and SwiftUI draw the same.
  // The progressbar is one element named by the label with the drawn value as its value
  // text, so the visible copies are hidden from assistive technology.
  const compact = component.variant === "compact";
  const labelText = <span className="lp-caption lp-progress-meter-label" aria-hidden="true">{label}</span>;
  const valueLabel = <b className="lp-caption lp-progress-meter-value" aria-hidden="true"><span>{valueText}</span></b>;
  const track = <span className="lp-progress-meter-track" aria-hidden="true"><i style={{ width: `${(clamped / max) * 100}%` }} /></span>;
  return (
    <div className={`lp-progress-meter ${compact ? "compact" : ""}`.trim()} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={clamped} aria-valuetext={valueText}>
      {compact
        ? <>{labelText}<span className="lp-progress-meter-row">{track}{valueLabel}</span></>
        : <><span className="lp-progress-meter-head">{labelText}{valueLabel}</span>{track}</>}
    </div>
  );
};

/**
 * Whole percent drawn beside `lp.progress`, rounded down so an unfinished task never
 * reads 100%. Multiplying before dividing keeps 29 of 100 at 29 rather than 28.99…;
 * the epsilon absorbs the same error for fractional values. Compose and SwiftUI copy it.
 */
function progressPercent(value: number, max: number): number {
  return Math.floor((value * 100) / max + 1e-9);
}

function SurfaceAvatarView({
  name,
  media,
  context,
}: {
  name: string;
  media: CoreMediaValue | null;
  context: RenderContext;
}) {
  const streaming = surfaceIsStreaming(context.state);
  const { src, onError } = useSurfaceImage(media?.url, context, { streaming });
  return src
    ? <img className="lp-avatar" src={src} alt={media?.alt ?? name} referrerPolicy="no-referrer" onError={onError} loading="lazy" />
    : <span className="lp-avatar lp-avatar-fallback" role="img" aria-label={name}>{name.slice(0, 1).toUpperCase()}</span>;
}

export const renderAvatar: ComponentRenderer = (component, context) => {
  const name = text(component, "name", context) ?? text(component, "label", context) ?? "Profile";
  const media = readMediaValue(resolveValue(component.media ?? component.image, context.binding, context.valueFunctions));
  return <SurfaceAvatarView name={name} media={media} context={context} />;
};

export const renderMediaFrame: ComponentRenderer = (component, context) => {
  const source = resolveValue(component.media ?? component.source, context.binding, context.valueFunctions);
  const title = text(component, "title", context);
  const streaming = surfaceIsStreaming(context.state);
  if (isRecord(component.tapAction)) {
    const poster = validImageUrl(source);
    const videoTitle = validDisplayText(title, 200);
    const play = resolveAction(component.tapAction, component, context);
    const playHandler = play?.kind === "event" && play.name === "playVideo" && validStableId(play.payload.id)
      && context.actionSession?.hostAccepts(play)
      ? actionHandler(component.tapAction, component, context)
      : undefined;
    const url = validLinkUrl(resolveValue(component.fallbackUrl, context.binding, context.valueFunctions));
    const activate = playHandler ?? (url
      ? actionHandler({ functionCall: { call: "openUrl", args: { url } } }, component, context)
      : undefined);
    const zh = isChineseLanguage(surfaceLocale(context));
    const label = playHandler ? (zh ? "播放" : "Play") : (zh ? "打开" : "Open");
    return withFallback(component, Boolean(videoTitle), (
      <figure className="lp-figure">
        <div aria-hidden="true"><CoreMedia key={poster} media={{ url: poster ?? undefined, alt: "" }} ratio="wide" context={context} streaming={streaming} /></div>
        {videoTitle ? <figcaption className="lp-caption">{videoTitle}</figcaption> : null}
        {activate && videoTitle ? (
          <button type="button" className={`lp-btn ${intentClass("ghost")}`} aria-label={`${label} ${videoTitle}`}
            disabled={activate.disabled} aria-busy={activate.pending} onClick={activate.disabled ? undefined : activate}>
            <LucideIcon name={playHandler ? "play" : "external-link"} size="sm" />
            <span>{label}</span>
          </button>
        ) : null}
      </figure>
    ));
  }
  const media = readMediaValue(source);
  return withFallback(component, Boolean(media || title), (
    <figure className="lp-figure">
      {media ? <CoreMedia media={media} ratio="wide" context={context} streaming={streaming} /> : null}
      {title ? <figcaption className="lp-caption">{title}</figcaption> : null}
    </figure>
  ));
};

export const renderActionRow: ComponentRenderer = (component, context) => <div className="lp-action-row">{renderChildren(component, context)}</div>;

export const renderAdContainer: ComponentRenderer = (component, context) => {
  const disclosure = text(component, "disclosureLabel", context) ?? "Sponsored";
  return <aside className="lp-card lp-ad" aria-label={disclosure}><p className="lp-kicker default">{disclosure}</p>{renderChildren(component, context)}</aside>;
};

export const renderChartElements: ComponentRenderer = (component, context) => {
  const summary = text(component, "summary", context) ?? text(component, "takeaway", context);
  const values = records(component, "values", context);
  return withFallback(component, Boolean(summary || values.length), (
    <figure className="lp-chart-elements">
      {summary ? <figcaption className="lp-body">{summary}</figcaption> : null}
      {values.length ? <ul className="lp-list">{values.map((entry, index) => <li key={index}>{chartRowText(entry)}</li>)}</ul> : null}
    </figure>
  ));
};

export const renderAsyncState: ComponentRenderer = (component, context) => {
  const state = text(component, "state", context) ?? "loading";
  const title = text(component, "title", context) ?? (state === "loading" ? "Loading" : "Content unavailable");
  const detail = text(component, "detail", context);
  const retry = actionHandler(component.retryAction, component, context);
  return (
    <section className="lp-card lp-async" aria-live={state === "error" ? "polite" : undefined} aria-busy={state === "loading"}>
      <p className="lp-title">{title}</p>
      {detail ? <p className="lp-body">{detail}</p> : null}
      {retry ? <button type="button" className="lp-btn ghost" onClick={retry} aria-disabled={retry?.disabled} aria-busy={retry?.pending}>Retry</button> : null}
    </section>
  );
};

