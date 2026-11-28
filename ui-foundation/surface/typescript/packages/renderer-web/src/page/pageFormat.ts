/**
 * Page-format (trim) presets.
 *
 * A2UI has no typography engine — page geometry lives in the authoring plan and
 * in the catalog's layout containers (ADR 0004, decision 8). The trim itself
 * travels next to the messages on `bundle.a2ui.page_format`, and the renderer
 * turns it into a fixed-ratio frame around the surface.
 *
 * Moved here from the playground's `withPageFrame` so the frame ships with the
 * renderer and the future share page gets it for free.
 */

export type PageOrientation = "portrait" | "landscape" | "square";
export type SpreadPolicy = "single" | "spread";

export type PageFormatSpec = {
  preset: string;
  orientation: PageOrientation;
  aspectWidth: number;
  aspectHeight: number;
  spreadPolicy: SpreadPolicy;
  /** Print pages cannot scroll; a false here makes the preview clip honestly. */
  pageScrollable: boolean;
  /** Whether internally-scrolling components (carousels etc.) are allowed. */
  allowsScrollableComponents: boolean;
};

/** The six trims the compiler stamps; kept client-side so a trim switch reframes before the next compile. */
export const pageFormatPresets: Readonly<Record<string, PageFormatSpec>> = {
  mag_portrait_iso: {
    preset: "mag_portrait_iso",
    orientation: "portrait",
    aspectWidth: 1.0,
    aspectHeight: 1.414,
    spreadPolicy: "single",
    pageScrollable: false,
    allowsScrollableComponents: false,
  },
  mag_portrait_letter: {
    preset: "mag_portrait_letter",
    orientation: "portrait",
    aspectWidth: 1.0,
    aspectHeight: 1.294,
    spreadPolicy: "single",
    pageScrollable: false,
    allowsScrollableComponents: false,
  },
  book_landscape_iso: {
    preset: "book_landscape_iso",
    orientation: "landscape",
    aspectWidth: 1.414,
    aspectHeight: 1.0,
    spreadPolicy: "spread",
    pageScrollable: false,
    allowsScrollableComponents: false,
  },
  book_landscape_letter: {
    preset: "book_landscape_letter",
    orientation: "landscape",
    aspectWidth: 1.294,
    aspectHeight: 1.0,
    spreadPolicy: "spread",
    pageScrollable: false,
    allowsScrollableComponents: false,
  },
  book_square: {
    preset: "book_square",
    orientation: "square",
    aspectWidth: 1.0,
    aspectHeight: 1.0,
    spreadPolicy: "single",
    pageScrollable: false,
    allowsScrollableComponents: false,
  },
  book_square_xl: {
    preset: "book_square_xl",
    orientation: "square",
    aspectWidth: 1.0,
    aspectHeight: 1.0,
    spreadPolicy: "single",
    pageScrollable: false,
    allowsScrollableComponents: false,
  },
};

export function resolvePageFormat(preset: string | null | undefined): PageFormatSpec | null {
  if (!preset) return null;
  return pageFormatPresets[preset] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asPositiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function asOrientation(value: unknown, fallback: PageOrientation): PageOrientation {
  return value === "portrait" || value === "landscape" || value === "square" ? value : fallback;
}

/**
 * Reads `bundle.a2ui.page_format`. Accepts either the full compiler object or a
 * bare preset id, so an early service build that only sends the name still
 * frames correctly.
 */
export function readPageFormatSpec(value: unknown): PageFormatSpec | null {
  if (typeof value === "string") return resolvePageFormat(value);
  if (!isRecord(value)) return null;

  const preset = typeof value.preset === "string" ? value.preset : null;
  const aspectWidth = asPositiveNumber(value.aspectWidth);
  const aspectHeight = asPositiveNumber(value.aspectHeight);

  if (aspectWidth === null || aspectHeight === null) return resolvePageFormat(preset);

  const fromPreset = resolvePageFormat(preset);
  return {
    preset: preset ?? "custom",
    orientation: asOrientation(value.orientation, aspectWidth > aspectHeight ? "landscape" : "portrait"),
    aspectWidth,
    aspectHeight,
    spreadPolicy: value.spreadPolicy === "spread" ? "spread" : "single",
    pageScrollable:
      typeof value.pageScrollable === "boolean" ? value.pageScrollable : (fromPreset?.pageScrollable ?? true),
    allowsScrollableComponents:
      typeof value.allowsScrollableComponents === "boolean"
        ? value.allowsScrollableComponents
        : (fromPreset?.allowsScrollableComponents ?? true),
  };
}

export function formatAspectRatio(pageFormat: PageFormatSpec): string {
  const normalized = pageFormat.aspectWidth / pageFormat.aspectHeight;
  return normalized >= 1
    ? `${trimZeros(normalized)}:1`
    : `1:${trimZeros(1 / normalized)}`;
}

function trimZeros(value: number): string {
  return value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}
