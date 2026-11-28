import type { CSSProperties, ReactNode } from "react";
import {
  isChildTemplate,
  isRecord,
  type A2uiComponent,
  type A2uiJsonObject,
  readBindingPointer,
  resolveBoolean,
  resolveRecordList,
  resolveString,
  resolveValue,
} from "./foundation.ts";
import {
  RenderComponent,
  childContext,
  readFallback,
  type PrintPartPolicy,
  type RenderContext,
} from "./runtime.tsx";
import { rendererCatalog, type RendererPrintSize } from "./catalog/catalog-index.generated.ts";
import { AtlasIcon, isRendererIconName } from "./AtlasIcon.tsx";

/* -------------------------------------------------------------- primitives */

export function text(component: A2uiComponent, key: string, context: RenderContext): string | null {
  return resolveString(component[key], context.binding, context.valueFunctions);
}

export function flag(component: A2uiComponent, key: string, context: RenderContext): boolean | null {
  return resolveBoolean(component[key], context.binding, context.valueFunctions);
}

export function numberValue(component: A2uiComponent, key: string, context: RenderContext): number | null {
  const value = resolveValue(component[key], context.binding, context.valueFunctions);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function recordValue(component: A2uiComponent, key: string, context: RenderContext): A2uiJsonObject | null {
  const value = resolveValue(component[key], context.binding, context.valueFunctions);
  return isRecord(value) ? value : null;
}

export function records(
  component: A2uiComponent,
  context: RenderContext,
  ...keys: string[]
): A2uiJsonObject[] {
  for (const key of keys) {
    if (component[key] === undefined) continue;
    const value = resolveRecordList(component[key], context.binding, context.valueFunctions);
    if (value.length > 0) return value;
  }
  return [];
}

export function stringFromRecord(record: A2uiJsonObject, ...keys: string[]): string | null {
  for (const key of keys) {
    if (typeof record[key] === "string" && record[key].length > 0) return record[key];
  }
  return null;
}

export function numberFromRecord(record: A2uiJsonObject, ...keys: string[]): number | null {
  for (const key of keys) {
    if (typeof record[key] === "number" && Number.isFinite(record[key])) return record[key];
  }
  return null;
}

export function accessibilityLabel(component: A2uiComponent, context: RenderContext): string | undefined {
  const label = component.accessibility?.label;
  return resolveString(label, context.binding, context.valueFunctions) ?? undefined;
}

function intentClass(value: unknown): string {
  return value === "accent" ? "accent" : value === "ghost" ? "ghost" : value === "danger" ? "danger" : "";
}

const printSizesByComponent = new Map<string, RendererPrintSize | null>(
  rendererCatalog.map((entry) => [entry.component, entry.printSize]),
);

export type PrintPartAttributes = {
  "data-print-part": string;
  "data-print-policy": PrintPartPolicy;
  style?: CSSProperties;
};

/** Stable part markers are the renderer's only content-level fit contract. */
export function printPart(
  component: A2uiComponent,
  part: string,
  fallbackPolicy: PrintPartPolicy = "content",
): PrintPartAttributes {
  // Repeated parts keep one stable contract name. The DOM can contain several
  // `item` nodes, but Atlas declares the clamp once as `item`, not `item-0`.
  const contractPart = part.replace(/-\d+$/, "");
  const printSize = printSizesByComponent.get(component.component);
  const protectedPart = printSize?.protectedParts?.includes(contractPart) ?? false;
  const clampLines = printSize?.clamp?.[contractPart];
  const policy: PrintPartPolicy = protectedPart
    ? "protected"
    : typeof clampLines === "number"
      ? "clamp"
      : fallbackPolicy;
  // Clamp mechanics stay the -webkit-box line clamp at every tier: a nowrap
  // single-line variant was tried on 2026-08-03 and reverted — nowrap sizes
  // ambient layout to max-content (a landscape masthead byline widened its
  // slot wrapper 194→212px). Padded shells (pills, inputs, buttons) put
  // printPart on an inner span instead, so the clamp box has no padding for a
  // cut line to leak into.
  return {
    "data-print-part": contractPart,
    "data-print-policy": policy,
    style:
      policy === "clamp" && typeof clampLines === "number"
        ? ({ "--print-clamp-lines": String(clampLines) } as CSSProperties)
        : undefined,
  };
}

export function ActionButton({
  label,
  onClick,
  intent,
  block,
  printAttributes,
  leadingIcon,
  trailingIcon,
}: {
  label: string;
  onClick?: (() => void) & { disabled?: boolean; pending?: boolean };
  intent?: unknown;
  block?: boolean;
  printAttributes?: PrintPartAttributes;
  leadingIcon?: unknown;
  trailingIcon?: unknown;
}) {
  return (
    <button
      type="button"
      className={`lp-btn ${intentClass(intent)} ${block ? "block" : ""}`.replace(/\s+/g, " ").trim()}
      onClick={onClick} aria-disabled={onClick?.disabled} aria-busy={onClick?.pending}
      disabled={!onClick || onClick.disabled}
      {...printAttributes}
    >
      {isRendererIconName(leadingIcon) ? <AtlasIcon name={leadingIcon} size="sm" /> : null}
      <span>{label}</span>
      {isRendererIconName(trailingIcon) ? <AtlasIcon name={trailingIcon} size="sm" /> : null}
    </button>
  );
}

/**
 * Honors the catalog's inlined `fallback` when a component's required content
 * did not resolve. `render_degraded` means "draw what you have".
 */
export function withFallback(component: A2uiComponent, hasContent: boolean, node: ReactNode): ReactNode {
  if (hasContent) return node;
  const fallback = readFallback(component);
  if (!fallback) return <EmptyComponent component={component} />;
  if (fallback.strategy === "hide") return null;
  if (fallback.strategy === "replace_with_text") {
    return (
      <p className="lp-body a2ui-fallback-text" data-a2ui-fallback="replace_with_text">
        {fallback.text ?? "Content unavailable."}
      </p>
    );
  }
  return node;
}

export function EmptyComponent({ component }: { component: A2uiComponent }) {
  return (
    <div className="a2ui-empty" data-a2ui-component={component.component}>
      <p className="lp-kicker default">No bound content</p>
      <p className="lp-caption">
        {component.component} · id <code>{component.id}</code>
      </p>
    </div>
  );
}

/* --------------------------------------------------------------- structure */

export function renderChildren(component: A2uiComponent, context: RenderContext): ReactNode[] {
  const children = component.children;

  if (Array.isArray(children)) {
    return children
      .filter((id): id is string => typeof id === "string")
      .map((id, index) => <RenderComponent key={id} componentId={id} context={childContext(context, component.id, undefined, index)} />);
  }

  if (isChildTemplate(children)) {
    const rows = resolveValue(children, context.binding, context.valueFunctions);
    const items = Array.isArray(rows) ? rows : resolveRecordList({ path: children.path }, context.binding);
    const basePointer = readBindingPointer({ path: children.path }, context.binding);
    const list = Array.isArray(rows) ? rows : items;
    const template = context.state.components[children.componentId];
    return list.map((_row, index) => {
      const itemPointer = basePointer ? `${basePointer}/${index}` : null;
      const repeatedContext = childContext(context, component.id, itemPointer, index);
      const itemId = template
        ? resolveString(template.itemId, repeatedContext.binding, repeatedContext.valueFunctions)
        : null;
      return (
        <RenderComponent
          key={`${children.componentId}-${itemId ?? index}`}
          componentId={children.componentId}
          context={repeatedContext}
        />
      );
    });
  }

  return [];
}
