/**
 * Pure style math for the three layout containers the N2 engine emits
 * (`LayoutPage_Default` / `LayoutGrid_Default` / `LayoutSlot_Default`).
 *
 * The engine ships absolute print geometry in points; the web preview renders
 * proportionally inside the trim-ratio page frame, so everything is converted
 * to percentages of the page (margins) or expressed through CSS grid tracks
 * (columns and gutters). Row heights are intentionally left content-driven:
 * the preview keeps the print grid's column structure and placement exact
 * while letting text take the vertical space it needs on screen.
 *
 * Zero React on purpose — this module is unit-tested with node --test like the
 * rest of the pure half of the package.
 */

const MM_TO_PT = 72 / 25.4;

type UnknownRecord = Record<string, unknown>;

function num(component: UnknownRecord, key: string): number | null {
  const value = component[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function pct(part: number | null, total: number | null): string | undefined {
  if (part === null || total === null || total <= 0) return undefined;
  return `${((part / total) * 100).toFixed(3)}%`;
}

/** Structurally assignable to React.CSSProperties without importing React here. */
export type StyleMap = {
  display?: "grid";
  paddingLeft?: string;
  paddingRight?: string;
  paddingTop?: string;
  paddingBottom?: string;
  gridTemplateColumns?: string;
  columnGap?: string;
  gridColumn?: string;
  gridRow?: string;
};

/**
 * Page margins as percentages of the trim box. Single-page preview assumption:
 * inner margin = left, outer = right (recto); verso mirroring is a paged-media
 * concern the preview does not model.
 */
export function layoutPageStyle(component: UnknownRecord): StyleMap {
  const pageWidthPt = num(component, "trimWidthMm") !== null ? num(component, "trimWidthMm")! * MM_TO_PT : null;
  const pageHeightPt = num(component, "trimHeightMm") !== null ? num(component, "trimHeightMm")! * MM_TO_PT : null;

  const style: StyleMap = {};
  const left = pct(num(component, "marginInnerPt"), pageWidthPt);
  const right = pct(num(component, "marginOuterPt"), pageWidthPt);
  const top = pct(num(component, "marginTopPt"), pageHeightPt);
  const bottom = pct(num(component, "marginBottomPt"), pageHeightPt);
  if (left) style.paddingLeft = left;
  if (right) style.paddingRight = right;
  if (top) style.paddingTop = top;
  if (bottom) style.paddingBottom = bottom;
  return style;
}

/**
 * Column tracks exactly as the engine computed them: N equal tracks separated
 * by the gutter, both expressed as fractions of the text-area width so the
 * grid scales with the page frame.
 */
export function layoutGridStyle(component: UnknownRecord): StyleMap {
  const columns = num(component, "columns");
  const style: StyleMap = { display: "grid" };
  if (columns === null || columns < 1) return style;

  style.gridTemplateColumns = `repeat(${Math.floor(columns)}, minmax(0, 1fr))`;

  const gutterPt = num(component, "gutterPt");
  const trackPt = num(component, "trackWidthPt");
  if (gutterPt !== null && trackPt !== null) {
    const total = Math.floor(columns) * trackPt + (Math.floor(columns) - 1) * gutterPt;
    const gap = pct(gutterPt, total);
    if (gap) style.columnGap = gap;
  }
  return style;
}

/** Grid placement straight from the engine's slot coordinates (1-based). */
export function layoutSlotStyle(component: UnknownRecord): StyleMap {
  const style: StyleMap = {};
  const col = num(component, "col");
  const colSpan = num(component, "colSpan");
  const row = num(component, "row");
  const rowSpan = num(component, "rowSpan");
  if (col !== null && colSpan !== null && colSpan >= 1) {
    style.gridColumn = `${Math.floor(col)} / span ${Math.floor(colSpan)}`;
  }
  if (row !== null && rowSpan !== null && rowSpan >= 1) {
    style.gridRow = `${Math.floor(row)} / span ${Math.floor(rowSpan)}`;
  }
  return style;
}

export const layoutContainerComponents = [
  "LayoutPage_Default",
  "LayoutGrid_Default",
  "LayoutSlot_Default",
] as const;

export function isLayoutContainer(component: string): boolean {
  return (layoutContainerComponents as readonly string[]).includes(component);
}

/* ------------------------------------------------------------- print mode --
 * Print-true rendering: the page is a fixed box in points (1pt = 1px before
 * zoom), the text area sits at the engine's margins, and every slot is an
 * absolute rectangle. The react half owns the zoom-to-fit measurement; the
 * math below stays pure so node --test covers it. */

/** Page box in pt. Falls back to trim mm when an older bundle lacks pt dims. */
export function printPageSize(component: UnknownRecord): { width: number; height: number } | null {
  const width = num(component, "pageWidthPt") ?? (num(component, "trimWidthMm") !== null ? num(component, "trimWidthMm")! * MM_TO_PT : null);
  const height = num(component, "pageHeightPt") ?? (num(component, "trimHeightMm") !== null ? num(component, "trimHeightMm")! * MM_TO_PT : null);
  if (width === null || height === null || width <= 0 || height <= 0) return null;
  return { width, height };
}

export type PrintBoxStyle = {
  position?: "absolute";
  left?: string;
  top?: string;
  width?: string;
  height?: string;
};

/** Text-area rectangle, absolute inside the page box (recto assumption: inner = left). */
export function printTextAreaStyle(component: UnknownRecord): PrintBoxStyle {
  const style: PrintBoxStyle = { position: "absolute" };
  const left = num(component, "marginInnerPt");
  const top = num(component, "marginTopPt");
  const width = num(component, "textAreaWidthPt");
  const height = num(component, "textAreaHeightPt");
  if (left !== null) style.left = `${left}px`;
  if (top !== null) style.top = `${top}px`;
  if (width !== null) style.width = `${width}px`;
  if (height !== null) style.height = `${height}px`;
  return style;
}

/** Slot rectangle, absolute inside the text area, straight from the engine. */
export function printSlotStyle(component: UnknownRecord): PrintBoxStyle {
  const style: PrintBoxStyle = { position: "absolute" };
  const x = num(component, "xPt");
  const y = num(component, "yPt");
  const width = num(component, "widthPt");
  const height = num(component, "heightPt");
  if (x !== null) style.left = `${x}px`;
  if (y !== null) style.top = `${y}px`;
  if (width !== null) style.width = `${width}px`;
  if (height !== null) style.height = `${height}px`;
  return style;
}

/**
 * Type scale derived from the engine's canvas: every role size is
 * bodySizePt x modularRatio^n (C-12), leading follows print conventions
 * (tighter as size grows), body leading is the engine's exact ratio so the
 * baseline grid the slots were budgeted against is the one the text sets in.
 * Emitted as CSS custom properties consumed by the print scope stylesheet.
 */
export function printTypeVariables(component: UnknownRecord): Record<string, string> | null {
  const body = num(component, "bodySizePt");
  if (body === null || body <= 0) return null;
  const ratioValue = num(component, "modularRatio");
  const ratio = ratioValue !== null && ratioValue > 1 ? ratioValue : 1.2;
  const bodyLh = num(component, "lineHeightRatio") ?? 1.45;
  const baseline = num(component, "baselinePt") ?? body * bodyLh;
  const size = (power: number) => `${(body * ratio ** power).toFixed(2)}px`;

  return {
    "--pp-body": `${body}px`,
    "--pp-body-lh": `${bodyLh}`,
    "--pp-baseline": `${baseline.toFixed(2)}px`,
    "--pp-display": size(4),
    "--pp-display-lh": "1.05",
    "--pp-title": size(2),
    "--pp-title-lh": "1.15",
    "--pp-heading": size(1),
    "--pp-heading-lh": "1.25",
    "--pp-dek": size(1),
    "--pp-dek-lh": "1.35",
    "--pp-caption": size(-1),
    "--pp-caption-lh": "1.35",
    "--pp-meta": size(-1),
    "--pp-meta-lh": "1.3",
    "--pp-stat": size(2),
    "--pp-stat-lh": "1.05",
  };
}
