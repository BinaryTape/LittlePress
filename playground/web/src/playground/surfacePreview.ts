import rendererCss from "@littlepress/renderer-web/styles.css?inline";
import { previewSheets } from "../shared/preview/previewStyles";

/**
 * The public renderer stylesheet a surface adopts inside its isolated preview shadow root.
 * Built once per page.
 */
let widgetSheets: CSSStyleSheet[] | null = null;
let reportSheets: CSSStyleSheet[] | null = null;

export function widgetSurfaceSheets(): CSSStyleSheet[] {
  widgetSheets ??= previewSheets([{ css: rendererCss }]);
  return widgetSheets;
}

export function reportSurfaceSheets(): CSSStyleSheet[] {
  reportSheets ??= previewSheets([{ css: rendererCss }]);
  return reportSheets;
}
