import { useEffect, useState } from "react";
import atlasPreviewCss from "../styles/preview/atlas-preview.css?inline";
import { PREVIEW_BOUNDARY_CLASS, absoluteUrls, previewSheets } from "../shared/preview/previewStyles";

/** Where the Atlas service is mounted behind the Vite proxy. */
export const ATLAS_SERVICE = "/atlas-lab";

/**
 * Component demos are plain HTML written against Atlas's own stylesheets: packs.css (the five
 * style packs as CSS variables), demo.css (the `lp-*` demo vocabulary) and fonts.css (the
 * embedded open-source fonts). They are read from the Atlas service and adopted, with the
 * Playground's frame rules, inside each demo's shadow root (shared/preview).
 *
 * Two adjustments make them work there without touching the tool's page:
 * - `:root` rules in packs.css become rules on the preview boundary, the root of the preview.
 * - Chromium ignores @font-face inside a shadow root, so the fonts are added to the page's font
 *   set, under names only these previews use ("LP Atlas Inter" rather than "Inter"), and the
 *   preview sheets are rewritten to those names. The tool's own text never picks them up.
 */
const FONT_PREFIX = "LP Atlas ";

type LoadedSheets = { sheets: CSSStyleSheet[] };
let loading: Promise<LoadedSheets> | null = null;

async function fetchText(path: string): Promise<string> {
  const response = await fetch(`${ATLAS_SERVICE}${path}`, { headers: { Accept: "text/css" } });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.text();
}

/** Registers fonts.css's faces on the page under prefixed names; returns the original family names. */
function registerFonts(fontsCss: string, baseURL: string): string[] {
  const parsed = new CSSStyleSheet();
  parsed.replaceSync(fontsCss);
  const families = new Set<string>();
  for (const rule of Array.from(parsed.cssRules)) {
    if (!(rule instanceof CSSFontFaceRule)) continue;
    const family = rule.style.getPropertyValue("font-family").replace(/^["']|["']$/g, "").trim();
    const source = absoluteUrls(rule.style.getPropertyValue("src"), baseURL);
    if (!family || !source) continue;
    families.add(family);
    const face = new FontFace(`${FONT_PREFIX}${family}`, source, {
      weight: rule.style.getPropertyValue("font-weight") || "normal",
      style: rule.style.getPropertyValue("font-style") || "normal",
      display: (rule.style.getPropertyValue("font-display") || "swap") as FontDisplay,
    });
    document.fonts.add(face);
  }
  return [...families];
}

function renameFamilies(css: string, families: readonly string[]): string {
  let next = css;
  for (const family of families) {
    const escaped = family.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    next = next.replace(new RegExp(`(["'])${escaped}\\1`, "g"), `"${FONT_PREFIX}${family}"`);
  }
  return next;
}

async function load(): Promise<LoadedSheets> {
  const [packs, demo, fonts] = await Promise.all([
    fetchText("/generated/packs.css"),
    fetchText("/lab/demo.css"),
    fetchText("/lab/fonts.css"),
  ]);
  const origin = window.location.origin;
  const families = registerFonts(fonts, `${origin}${ATLAS_SERVICE}/lab/fonts.css`);
  const scoped = (css: string) => renameFamilies(css.replace(/:root\b/g, `.${PREVIEW_BOUNDARY_CLASS}`), families);
  return {
    sheets: previewSheets([
      { css: scoped(packs), baseURL: `${origin}${ATLAS_SERVICE}/generated/` },
      { css: scoped(demo), baseURL: `${origin}${ATLAS_SERVICE}/lab/` },
      { css: atlasPreviewCss },
    ]),
  };
}

/**
 * The sheets every Atlas demo preview adopts, or null while they load; `error` when the service
 * did not answer. A new `attempt` reads them again after a failure (they are read once per page).
 */
export function useAtlasPreviewSheets(attempt = 0): { sheets: CSSStyleSheet[] | null; error: boolean } {
  const [state, setState] = useState<{ sheets: CSSStyleSheet[] | null; error: boolean }>({ sheets: null, error: false });
  useEffect(() => {
    let active = true;
    if (attempt > 0) setState((current) => (current.error ? { sheets: null, error: false } : current));
    loading ??= load().catch((error: unknown) => {
      loading = null;
      throw error;
    });
    loading.then(
      (loaded) => { if (active) setState({ sheets: loaded.sheets, error: false }); },
      () => { if (active) setState({ sheets: null, error: true }); },
    );
    return () => { active = false; };
  }, [attempt]);
  return state;
}
