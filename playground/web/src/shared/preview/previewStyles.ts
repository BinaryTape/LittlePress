/**
 * Style sheets for content shown inside an `IsolatedPreview` shadow root.
 *
 * A preview shows what a Host app would draw, so nothing from the tool's own styles may
 * reach it. Selectors from the page cannot cross a shadow root, but inherited properties
 * (font, colour, line height, letter spacing, colour scheme…) and every custom property
 * still flow in through inheritance. The boundary sheet stops both at the first element
 * inside the shadow root:
 *
 * - `all: initial` resets every standard property, so the preview starts from the CSS
 *   initial values a blank page has, then a fixed, documented baseline is set on top.
 * - `all` does not touch custom properties, so every custom property the preview's own
 *   sheets read (`var(--x)`) is set to `initial` there, which makes it unset unless the
 *   preview's sheets define it again. A tool theme that happens to use the same name
 *   (`--accent`, `--background`, `--font-sans`…) therefore never reaches the preview.
 *
 * Constructable style sheets are shared by every preview that adopts them, so a page with
 * many previews parses each sheet once.
 */

/** The element inside every preview shadow root that carries the boundary. */
export const PREVIEW_BOUNDARY_CLASS = "lp-preview-boundary";

/** The baseline a preview starts from: a blank page in a system font, black on white text colour. */
const BOUNDARY_BASELINE = [
  "display: block",
  "font-family: system-ui, -apple-system, \"Segoe UI\", sans-serif",
  "font-size: 16px",
  "font-weight: 400",
  "line-height: normal",
  "letter-spacing: normal",
  "color: #000",
  "color-scheme: light",
  "text-align: start",
  "direction: ltr",
];

/** Every custom property name the given CSS reads with `var(--name…)`. */
export function referencedCustomProperties(cssTexts: readonly string[]): string[] {
  const names = new Set<string>();
  for (const css of cssTexts) {
    for (const match of css.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) names.add(match[1]);
  }
  return [...names].sort();
}

/** The boundary rule for previews whose own sheets are `cssTexts`. */
export function boundaryCss(cssTexts: readonly string[]): string {
  const resets = referencedCustomProperties(cssTexts).map((name) => `${name}: initial`);
  return `.${PREVIEW_BOUNDARY_CLASS} {\n  all: initial;\n  ${[...BOUNDARY_BASELINE, ...resets].join(";\n  ")};\n}\n`;
}

/**
 * Relative `url()`s resolved against `baseURL`. Chromium resolves a constructed sheet's URLs
 * against the document, not the `baseURL` option, so they are made absolute here instead.
 */
export function absoluteUrls(css: string, baseURL: string): string {
  return css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (match, _quote: string, url: string) =>
    /^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(url) ? match : `url("${new URL(url, baseURL).href}")`);
}

function sheetFrom(css: string, baseURL?: string): CSSStyleSheet {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(baseURL ? absoluteUrls(css, baseURL) : css);
  return sheet;
}

export type PreviewSheetSource = { css: string; baseURL?: string };

/**
 * The sheets a preview adopts: the boundary first, then the preview's own sheets in order.
 * `@import` is not allowed in a constructed sheet, so sources must already be inlined
 * (Vite's `?inline` does that for local CSS).
 */
export function previewSheets(sources: readonly PreviewSheetSource[]): CSSStyleSheet[] {
  return [
    sheetFrom(boundaryCss(sources.map((source) => source.css))),
    ...sources.map((source) => sheetFrom(source.css, source.baseURL)),
  ];
}
