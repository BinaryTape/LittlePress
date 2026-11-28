/**
 * The theme a Host gives the SDK: explicit values, no style-pack name. `checkTheme` applies the
 * shape and contrast rules of ui-foundation/surface/contracts/schema/appearance.json; `completeTheme`
 * fills every optional value so renderers never guess. See docs/architecture/host-appearance.md §4, §7.
 */

import { contrastRatio, isHex, isHexAlpha, mix, over, withAlpha } from "./colour.ts";
import { themePresets } from "./presets.generated.ts";

export const themeSchema = "littlepress.theme/1";

export const requiredColours = [
  "background", "surface", "surfaceVariant", "text", "textVariant", "accent", "onAccent", "outline",
  "positive", "warning", "danger", "info", "series1", "series2", "series3", "series4",
] as const;
export const optionalColours = [
  "highlight", "surfaceDisabled", "textDisabled", "onAccentVariant", "hover", "accentContainer",
] as const;
export const controlColours = [
  "fill", "stroke", "active", "onActive", "tabSurface", "tabActiveSurface", "tabText", "tabActiveText",
  "tabIndicator", "thumbFill",
] as const;
export const typeRoles = [
  "display", "headline", "titleLarge", "titleSmall", "bodyLarge", "bodyMedium", "bodySmall", "labelLarge", "labelSmall",
] as const;

export type RequiredColour = (typeof requiredColours)[number];
export type OptionalColour = (typeof optionalColours)[number];
export type ControlColour = (typeof controlColours)[number];
export type TypeRoleName = (typeof typeRoles)[number];

export type ThemeColours = Record<RequiredColour, string> & Partial<Record<OptionalColour, string>>;
export interface ShadowLayer { x: number; y: number; blur: number; spread: number; color: string }
export interface TypeRole { size: number; lineHeight: number; weight: number; font?: "display" | "text" }
export interface ThemeFont { name?: string; generic: "sans-serif" | "serif" }

export interface ThemeModeValues {
  color: ThemeColours;
  highContrastColor?: Partial<Record<"textVariant" | "accent" | "onAccent" | "outline", string>>;
  controlColor?: Partial<Record<ControlColour, string>>;
  shadow?: { card?: ShadowLayer[]; controlTab?: ShadowLayer[] };
}

export interface ThemeControls {
  tabs?: "underline" | "segmented";
  tabsFullWidth?: boolean;
  fields?: "standard" | "filled";
  markRadius?: number; trackHeight?: number; thumbWidth?: number; thumbHeight?: number; thumbRadius?: number;
  tabRadius?: number; tabTrackPadding?: number; tabSegmentRadius?: number; tabPaddingX?: number; tabGap?: number;
  tabWeight?: number; tabActiveWeight?: number;
}

export interface Theme {
  schema: typeof themeSchema;
  id?: string;
  light: ThemeModeValues;
  dark: ThemeModeValues;
  font?: { display?: ThemeFont; text?: ThemeFont };
  type?: Partial<Record<TypeRoleName, TypeRole>>;
  tracking?: { overline?: number; meta?: number };
  space?: Partial<Record<"2xs" | "xs" | "sm" | "md" | "lg" | "xl" | "2xl" | "blockGap", number>>;
  size?: Partial<Record<"control" | "row" | "avatar" | "icon" | "minTouchTarget", number>>;
  radius?: Partial<Record<"control" | "surface" | "surfaceLarge" | "pill", number>>;
  controls?: ThemeControls;
}

/** One reason a theme or display setting was refused, reported as the `appearance_rejected` diagnostic. */
export interface AppearanceProblem {
  /** JSON path of the value, for example `light.color.accent`. */
  path: string;
  code: "missing" | "type" | "format" | "range" | "unknown" | "contrast";
  /** For `contrast`: the colour the text sits on, the ratio reached and the ratio required. */
  against?: string;
  ratio?: number;
  minimum?: number;
}

/** Text colour, the colour it sits on. Each pair must reach `minimumContrast` in both modes. */
export const contrastPairs: ReadonlyArray<readonly [RequiredColour, RequiredColour]> = [
  ["text", "background"], ["text", "surface"], ["text", "surfaceVariant"],
  ["textVariant", "surface"], ["textVariant", "surfaceVariant"],
  ["accent", "surface"], ["accent", "surfaceVariant"],
  ["onAccent", "accent"],
];
export const minimumContrast = 4.5;
export const minimumHighContrast = 7;

type Rule = (value: unknown, path: string, problems: AppearanceProblem[]) => void;

const number = (min: number, max: number, integer = false): Rule => (value, path, problems) => {
  if (typeof value !== "number" || !Number.isFinite(value) || (integer && !Number.isInteger(value))) {
    problems.push({ path, code: "type" });
  } else if (value < min || value > max) {
    problems.push({ path, code: "range" });
  }
};
const oneOf = (...values: readonly unknown[]): Rule => (value, path, problems) => {
  if (!values.includes(value)) problems.push({ path, code: "format" });
};
const hex: Rule = (value, path, problems) => { if (!isHex(value)) problems.push({ path, code: "format" }); };
const hexAlpha: Rule = (value, path, problems) => { if (!isHexAlpha(value)) problems.push({ path, code: "format" }); };
const text = (max: number): Rule => (value, path, problems) => {
  if (typeof value !== "string" || value.length === 0 || value.length > max) problems.push({ path, code: "format" });
};
const boolean: Rule = (value, path, problems) => { if (typeof value !== "boolean") problems.push({ path, code: "type" }); };

function object(fields: Record<string, Rule>, required: readonly string[] = []): Rule {
  return (value, path, problems) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      problems.push({ path, code: "type" });
      return;
    }
    const record = value as Record<string, unknown>;
    for (const key of required) if (!(key in record)) problems.push({ path: join(path, key), code: "missing" });
    for (const [key, item] of Object.entries(record)) {
      const rule = fields[key];
      if (!rule) problems.push({ path: join(path, key), code: "unknown" });
      else rule(item, join(path, key), problems);
    }
  };
}
const join = (path: string, key: string): string => (path ? `${path}.${key}` : key);
const each = (keys: readonly string[], rule: Rule): Record<string, Rule> => Object.fromEntries(keys.map((key) => [key, rule]));

const shadow: Rule = (value, path, problems) => {
  if (!Array.isArray(value) || value.length > 3) {
    problems.push({ path, code: "type" });
    return;
  }
  const layer = object({
    x: number(-16, 16), y: number(-16, 16), blur: number(0, 48), spread: number(-16, 16), color: hexAlpha,
  }, ["x", "y", "blur", "spread", "color"]);
  value.forEach((item, index) => layer(item, `${path}.${index}`, problems));
};

const modeValues = object({
  // The page background is the opaque base; every other colour may be translucent and is painted over it.
  color: object({ ...each(requiredColours, hexAlpha), background: hex, ...each(optionalColours, hexAlpha) }, requiredColours),
  highContrastColor: object(each(["textVariant", "accent", "onAccent", "outline"], hex)),
  controlColor: object(each(controlColours, hexAlpha)),
  shadow: object({ card: shadow, controlTab: shadow }),
}, ["color"]);

const themeShape = object({
  schema: oneOf(themeSchema),
  id: text(80),
  light: modeValues,
  dark: modeValues,
  font: object(each(["display", "text"], object({ name: text(80), generic: oneOf("sans-serif", "serif") }, ["generic"]))),
  type: object(each(typeRoles, object({
    size: number(10, 72), lineHeight: number(1, 2), weight: number(300, 800, true), font: oneOf("display", "text"),
  }, ["size", "lineHeight", "weight"]))),
  tracking: object(each(["overline", "meta"], number(0, 0.3))),
  space: object(each(["2xs", "xs", "sm", "md", "lg", "xl", "2xl", "blockGap"], number(0, 64))),
  size: object({
    control: number(32, 96), row: number(32, 120), avatar: number(16, 96), icon: number(12, 48), minTouchTarget: number(0, 160),
  }),
  radius: object(each(["control", "surface", "surfaceLarge", "pill"], number(0, 999))),
  controls: object({
    tabs: oneOf("underline", "segmented"),
    tabsFullWidth: boolean,
    fields: oneOf("standard", "filled"),
    markRadius: number(0, 999), trackHeight: number(1, 16), thumbWidth: number(4, 40), thumbHeight: number(4, 40),
    thumbRadius: number(0, 999), tabRadius: number(0, 999), tabTrackPadding: number(0, 8), tabSegmentRadius: number(0, 999),
    tabPaddingX: number(0, 32), tabGap: number(0, 16), tabWeight: number(300, 800, true), tabActiveWeight: number(300, 800, true),
  }),
}, ["schema", "light", "dark"]);

/**
 * The required colours as the screen shows them: the surface over the page background, the variant
 * surface over the surface, the accent over the surface, button text over the accent, and every other
 * colour over the surface. Contrast and the derived colours are computed from these.
 */
export function solidColours(color: ThemeColours): Record<RequiredColour, string> {
  const background = color.background;
  const surface = over(color.surface, background);
  const accent = over(color.accent, surface);
  const solid = { background, surface, surfaceVariant: over(color.surfaceVariant, surface), accent, onAccent: over(color.onAccent, accent) } as Record<RequiredColour, string>;
  for (const name of requiredColours) if (!(name in solid)) solid[name] = over(color[name], surface);
  return solid;
}

/** `foreground` as it shows on `background`: translucent text takes the colour beneath it. */
function shown(color: Record<RequiredColour, string>, raw: ThemeColours, foreground: RequiredColour, background: RequiredColour): string {
  return foreground === "onAccent" ? color.onAccent : over(raw[foreground], color[background]);
}

function contrastProblems(theme: Theme): AppearanceProblem[] {
  const problems: AppearanceProblem[] = [];
  for (const mode of ["light", "dark"] as const) {
    const raw = theme[mode].color;
    const color = solidColours(raw);
    for (const [foreground, background] of contrastPairs) {
      const ratio = contrastRatio(shown(color, raw, foreground, background), color[background]);
      if (ratio < minimumContrast) {
        problems.push({
          path: `${mode}.color.${foreground}`, code: "contrast", against: `${mode}.color.${background}`,
          ratio: Math.round(ratio * 100) / 100, minimum: minimumContrast,
        });
      }
    }
    const high = theme[mode].highContrastColor;
    if (high) {
      const resolved = solidColours({ ...raw, ...high });
      for (const [foreground, background] of contrastPairs) {
        if (!(foreground in high) && !(background in high)) continue;
        const ratio = contrastRatio(shown(resolved, { ...raw, ...high }, foreground, background), resolved[background]);
        if (ratio < minimumHighContrast) {
          const [own, other] = foreground in high ? [foreground, background] : [background, foreground];
          problems.push({
            path: `${mode}.highContrastColor.${own}`, code: "contrast",
            against: `${mode}.${other in high ? "highContrastColor" : "color"}.${other}`,
            ratio: Math.round(ratio * 100) / 100, minimum: minimumHighContrast,
          });
        }
      }
    }
  }
  return problems;
}

/**
 * Every problem with `value` as a theme; an empty list means it is clean. `unknown` (a field this
 * version does not know, for example a token a newer version added) does not stop the theme from
 * being used: Hosts ignore the field and report it as a warning. Every other code refuses the
 * theme. Tools that write themes treat any problem, `unknown` included, as an error.
 */
export function checkTheme(value: unknown): AppearanceProblem[] {
  const problems: AppearanceProblem[] = [];
  themeShape(value, "", problems);
  return problems.some(refusesTheme) ? problems : [...problems, ...contrastProblems(value as Theme)];
}

/** Whether a problem stops the theme from being used. Only `unknown` does not. */
export function refusesTheme(problem: AppearanceProblem): boolean {
  return problem.code !== "unknown";
}

/** `theme` without the fields `checkTheme` reported as `unknown`, so nothing unknown reaches drawing. */
export function withoutUnknownFields(theme: Theme, problems: readonly AppearanceProblem[]): Theme {
  const unknown = problems.filter((problem) => problem.code === "unknown");
  if (unknown.length === 0) return theme;
  const copy = JSON.parse(JSON.stringify(theme)) as Record<string, unknown>;
  for (const { path } of unknown) removeAt(copy, path);
  return copy as unknown as Theme;
}

/**
 * Removes the field `path` names, following the theme's own keys level by level: a key that itself
 * contains dots (`"radius.control"` at the top) is that one key, not the nested `radius.control`.
 */
function removeAt(node: unknown, path: string): boolean {
  if (!node || typeof node !== "object") return false;
  const record = node as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, path)) {
    delete record[path];
    return true;
  }
  for (const key of Object.keys(record)) {
    if (path.startsWith(`${key}.`) && removeAt(record[key], path.slice(key.length + 1))) return true;
  }
  return false;
}

/** A theme with every optional value filled in. */
export interface CompleteTheme {
  id: string;
  light: CompleteModeValues;
  dark: CompleteModeValues;
  font: { display: ThemeFont; text: ThemeFont };
  type: Record<TypeRoleName, Required<TypeRole>>;
  tracking: { overline: number; meta: number };
  space: Record<"2xs" | "xs" | "sm" | "md" | "lg" | "xl" | "2xl" | "blockGap", number>;
  size: Record<"control" | "row" | "avatar" | "icon" | "minTouchTarget", number>;
  radius: Record<"control" | "surface" | "surfaceLarge" | "pill", number>;
  controls: Required<ThemeControls>;
}

export interface CompleteModeValues {
  color: Record<RequiredColour | OptionalColour, string>;
  highContrastColor: Partial<Record<"textVariant" | "accent" | "onAccent" | "outline", string>>;
  controlColor: Record<ControlColour, string>;
  shadow: { card: ShadowLayer[]; controlTab: ShadowLayer[] };
}

/** Control sizes used when a theme draws filled fields or segmented tabs without giving them. */
const defaultControls: Required<ThemeControls> = {
  tabs: "underline", tabsFullWidth: false, fields: "standard",
  markRadius: 4, trackHeight: 4, thumbWidth: 18, thumbHeight: 18, thumbRadius: 999, tabRadius: 8,
  tabTrackPadding: 1, tabSegmentRadius: 7, tabPaddingX: 12, tabGap: 0, tabWeight: 400, tabActiveWeight: 600,
};

function completeMode(values: ThemeModeValues, mode: "light" | "dark", controls: Required<ThemeControls>): CompleteModeValues {
  const c = values.color;
  const solid = solidColours(c);
  const color = {
    ...c,
    highlight: c.highlight ?? c.series4,
    surfaceDisabled: c.surfaceDisabled ?? mix(solid.text, solid.surface, 0.08),
    textDisabled: c.textDisabled ?? mix(solid.text, solid.surface, 0.45),
    onAccentVariant: c.onAccentVariant ?? mix(solid.onAccent, solid.accent, 0.75),
    hover: c.hover ?? withAlpha(solid.text, 0.06),
    accentContainer: c.accentContainer ?? withAlpha(solid.accent, mode === "light" ? 0.12 : 0.16),
  };
  const given = values.controlColor ?? {};
  const active = given.active ?? c.accent;
  const controlColor: Record<ControlColour, string> = {
    fill: given.fill ?? c.surface,
    stroke: given.stroke ?? c.textVariant,
    active,
    onActive: given.onActive ?? c.onAccent,
    tabSurface: given.tabSurface ?? withAlpha(solid.text, mode === "light" ? 0.05 : 0.06),
    tabActiveSurface: given.tabActiveSurface ?? (mode === "light" ? c.surface : mix(solid.text, solid.surface, 0.14)),
    tabText: given.tabText ?? c.textVariant,
    tabActiveText: given.tabActiveText ?? c.text,
    tabIndicator: given.tabIndicator ?? (controls.tabs === "underline" ? c.accent : "#00000000"),
    thumbFill: given.thumbFill ?? active,
  };
  return {
    color,
    highContrastColor: { ...(values.highContrastColor ?? {}) },
    controlColor,
    shadow: {
      card: values.shadow?.card ?? (mode === "light" ? [{ x: 0, y: 1, blur: 2, spread: 0, color: "#0000000A" }] : []),
      controlTab: values.shadow?.controlTab ?? [{ x: 0, y: 0, blur: 0, spread: 1, color: c.outline }],
    },
  };
}

/** Fill every optional value of a checked theme. Absent values come from the default theme or the formulas above. */
export function completeTheme(theme: Theme): CompleteTheme {
  const base = themePresets.neutral;
  const controls = { ...defaultControls, ...(theme.controls ?? {}) };
  const type = Object.fromEntries(typeRoles.map((role) => {
    const value = theme.type?.[role] ?? base.type![role]!;
    return [role, { font: "display", ...value }];
  })) as Record<TypeRoleName, Required<TypeRole>>;
  return {
    id: theme.id ?? "custom",
    light: completeMode(theme.light, "light", controls),
    dark: completeMode(theme.dark, "dark", controls),
    font: { display: theme.font?.display ?? base.font!.display!, text: theme.font?.text ?? base.font!.text! },
    type,
    tracking: { ...(base.tracking as { overline: number; meta: number }), ...(theme.tracking ?? {}) },
    space: { ...(base.space as CompleteTheme["space"]), ...(theme.space ?? {}) },
    size: { minTouchTarget: 0, ...(base.size as Omit<CompleteTheme["size"], "minTouchTarget">), ...(theme.size ?? {}) },
    radius: { ...(base.radius as CompleteTheme["radius"]), ...(theme.radius ?? {}) },
    controls,
  };
}
