/**
 * Write a resolved appearance as the CSS custom properties the renderer stylesheet reads. The
 * names are the ones the style packs have always set, so the components need no change; the
 * values now come from the Host's appearance instead of a `data-pack` selector.
 */

import { resolveAppearance, type AppearanceResult, type ResolvedAppearance } from "./resolve.ts";
import { scaleTextSize } from "./textScale.ts";
import type { ShadowLayer, ThemeFont, TypeRoleName } from "./theme.ts";

const typeTokens: Readonly<Record<TypeRoleName, string>> = {
  display: "display",
  headline: "headline",
  titleLarge: "title-large",
  titleSmall: "title-small",
  bodyLarge: "body-large",
  bodyMedium: "body-medium",
  bodySmall: "body-small",
  labelLarge: "label-large",
  labelSmall: "label-small",
};

const colourTokens = {
  background: "background",
  surface: "surface",
  surfaceVariant: "surface-variant",
  surfaceDisabled: "surface-disabled",
  text: "text",
  textVariant: "text-variant",
  textDisabled: "text-disabled",
  onAccent: "text-reverse",
  onAccentVariant: "text-reverse-variant",
  hover: "hover",
  accent: "accent",
  accentContainer: "accent-container",
  outline: "outline",
  positive: "pass",
  warning: "caution",
  danger: "error",
  info: "extend-blue",
  highlight: "extend-red",
  series1: "series-1",
  series2: "series-2",
  series3: "series-3",
  series4: "series-4",
} as const;

const controlColourTokens = {
  fill: "control-fill",
  stroke: "control-stroke",
  active: "control-active",
  onActive: "control-on-active",
  tabSurface: "control-tab-surface",
  tabActiveSurface: "control-tab-active-surface",
  tabText: "control-tab-text",
  tabActiveText: "control-tab-active-text",
  tabIndicator: "control-tab-indicator",
  thumbFill: "control-thumb-fill",
} as const;

/** Component-facing names and the theme variable each one reads. */
const aliases: ReadonlyArray<readonly [string, string]> = [
  ["bg", "background"], ["surface-2", "surface-variant"], ["ink", "text"], ["ink-2", "text-variant"],
  ["muted", "text-variant"], ["hairline", "outline"], ["accent-ink", "text-reverse"], ["accent-soft", "accent-container"],
  ["ok", "pass"], ["warn", "caution"], ["live", "error"], ["team-a", "extend-red"], ["team-b", "extend-blue"],
  ["title", "headline"], ["heading", "title-small"], ["dek", "body-large"], ["body", "body-medium"],
  ["caption", "label-small"], ["overline", "label-small"], ["meta", "label-small"], ["stat", "display"],
  ["btn", "label-large"], ["radius-card", "radius-surface-lg"], ["radius-media", "radius-surface"],
  ["radius-btn", "radius-control"],
];

const px = (value: number): string => `${Math.round(value * 100) / 100}px`;

function fontStack(font: ThemeFont): string {
  const generic = font.generic === "serif" ? "var(--sys-serif)" : "var(--sys-sans)";
  return font.name ? `'${font.name.replace(/['\\]/g, "")}', ${generic}` : generic;
}

function shadow(layers: readonly ShadowLayer[]): string {
  if (layers.length === 0) return "none";
  return layers.map((layer) => `${px(layer.x)} ${px(layer.y)} ${px(layer.blur)} ${px(layer.spread)} ${layer.color}`).join(", ");
}

/** How much text-sized parts (icons, control and row heights) grow: the ratio body text grows by. */
export function textSizedFactor(appearance: ResolvedAppearance): number {
  const body = appearance.type.bodyMedium.size;
  return scaleTextSize(body, appearance.textScale) / body;
}

/**
 * The system font stacks the stylesheet defines on every surface. Elements outside a surface (the
 * Host's own buttons) need them too, so `useLittlePressAppearance().cssVariables` includes them.
 */
export const systemFontStacks: Readonly<Record<string, string>> = {
  "--sys-sans": 'system-ui, -apple-system, "PingFang SC", "Noto Sans SC", sans-serif',
  "--sys-serif": 'Georgia, "Songti SC", serif',
  "--sys-mono": 'ui-monospace, "SF Mono", Menlo, monospace',
};

/** CSS custom properties for a surface root, keyed with their leading `--`. */
export function appearanceCssVariables(appearance: ResolvedAppearance): Record<string, string> {
  const variables: Record<string, string> = {};
  const set = (name: string, value: string): void => { variables[`--${name}`] = value; };

  for (const [name, token] of Object.entries(colourTokens)) set(token, appearance.color[name as keyof typeof colourTokens]);
  for (const [name, token] of Object.entries(controlColourTokens)) {
    set(token, appearance.controlColor[name as keyof typeof controlColourTokens]);
  }
  set("shadow-card", shadow(appearance.shadow.card));
  set("control-tab-shadow", shadow(appearance.shadow.controlTab));

  set("font-display", fontStack(appearance.font.display));
  set("font-text", fontStack(appearance.font.text));
  for (const [role, token] of Object.entries(typeTokens)) {
    const style = appearance.type[role as TypeRoleName];
    set(token, `${style.weight} ${px(scaleTextSize(style.size, appearance.textScale))}/${style.lineHeight} var(--font-${style.font})`);
  }
  set("overline-tracking", `${appearance.tracking.overline}em`);
  set("meta-tracking", `${appearance.tracking.meta}em`);

  for (const [name, value] of Object.entries(appearance.space)) set(name === "blockGap" ? "block-gap" : `space-${name}`, px(value));
  const grow = textSizedFactor(appearance);
  set("size-control", px(appearance.size.control * grow));
  set("size-row", px(appearance.size.row * grow));
  set("size-avatar", px(appearance.size.avatar));
  set("size-icon", px(appearance.size.icon * grow));
  set("radius-control", px(appearance.radius.control));
  set("radius-surface", px(appearance.radius.surface));
  set("radius-surface-lg", px(appearance.radius.surfaceLarge));
  set("radius-pill", px(appearance.radius.pill));

  const controls = appearance.controls;
  set("control-corner", "var(--radius-surface)");
  set("control-mark-radius", px(controls.markRadius));
  set("control-track-height", px(controls.trackHeight));
  set("control-thumb-width", px(controls.thumbWidth * grow));
  set("control-thumb-height", px(controls.thumbHeight * grow));
  set("control-thumb-radius", px(controls.thumbRadius));
  set("control-tab-radius", px(controls.tabRadius));
  set("control-tab-track-padding", px(controls.tabTrackPadding));
  set("control-tab-segment-radius", px(controls.tabSegmentRadius));
  set("control-tab-padding-x", px(controls.tabPaddingX));
  set("control-tab-gap", px(controls.tabGap));
  set("control-tab-weight", String(controls.tabWeight));
  set("control-tab-active-weight", String(controls.tabActiveWeight));
  set("control-tab-grow", controls.tabsFullWidth ? "1" : "0");

  // The same names every style pack defined, so a Host's own theme reaches every component.
  for (const [name, target] of aliases) set(name, `var(--${target})`);

  set("lp-min-touch", px(appearance.minTouchTarget));
  set("lp-text-scale", String(appearance.textScale));
  // Fixed pixel sizes in the stylesheet (labels, tabs, code) grow by the same ratio as body text.
  set("lp-text-zoom", String(Math.round(grow * 1000) / 1000));
  return variables;
}

/** The variables a theme's light and dark colours differ in. Shadows do too, but paper shows none. */
const modeTokens: readonly string[] = [...Object.values(colourTokens), ...Object.values(controlColourTokens)];

/**
 * The light values of a dark surface, as `--lp-print-<name>`. Paper is white, so the print styles
 * (`browser-print.css`) put them in place of the dark ones. A light surface needs none.
 */
export function printCssVariables({ resolved, theme }: AppearanceResult): Record<string, string> {
  if (resolved.mode === "light") return {};
  const light = appearanceCssVariables(resolveAppearance({ theme, colorMode: "light", contrast: resolved.contrast }).resolved);
  return Object.fromEntries(modeTokens.map((name) => [`--lp-print-${name}`, light[`--${name}`]]));
}

/** Attributes the stylesheet selects on: control shapes, motion and the large-text layout. */
export function appearanceDataAttributes(appearance: ResolvedAppearance): Record<string, string> {
  return {
    "data-mode": appearance.mode,
    "data-contrast": appearance.contrast,
    "data-fields": appearance.controls.fields,
    "data-tabs": appearance.controls.tabs,
    "data-tabs-full": appearance.controls.tabsFullWidth ? "true" : "false",
    "data-reduced-motion": appearance.reducedMotion ? "true" : "false",
    "data-text-scale": appearance.textScale >= 1.5 ? "large" : "normal",
  };
}
