/**
 * Resolve what a Host set and what the system reports into the values renderers, Aegis programs
 * and the Host's own screens use. See docs/architecture/host-appearance.md §3, §5.
 */

import { adjustForContrast, contrastRatio, over } from "./colour.ts";
import { themePresets } from "./presets.generated.ts";
import {
  checkTheme, completeTheme, minimumContrast, minimumHighContrast, refusesTheme, solidColours, withoutUnknownFields,
  type AppearanceProblem, type CompleteModeValues, type CompleteTheme, type Theme,
} from "./theme.ts";

/** What a Host sets. Every field is optional; an absent field follows the system. */
export interface Appearance {
  theme?: Theme;
  colorMode?: "light" | "dark" | "system";
  /** Multiplied with the system text size; clamped to 0.85–3. */
  textScale?: number;
  contrast?: "standard" | "high" | "system";
  boldText?: boolean;
  /** `true` turns motion off. The Host cannot turn motion back on once the system has turned it off. */
  reducedMotion?: boolean;
  /** Smallest tappable size in dp, pt or CSS px; never below the platform floor. */
  minTouchTarget?: number;
}

/** What the platform reports. Web reads media queries; Android and iOS read their accessibility settings. */
export interface SystemAppearance {
  dark?: boolean;
  /** System text size as a multiplier (Android `fontScale`, iOS content size, browser root size / 16). */
  textScale?: number;
  highContrast?: boolean;
  boldText?: boolean;
  reducedMotion?: boolean;
}

export type AppearancePlatform = "web" | "android" | "ios";

export const touchTargetFloor: Readonly<Record<AppearancePlatform, number>> = { web: 44, android: 48, ios: 44 };
export const textScaleRange = { min: 0.85, max: 3 } as const;

/** The Host's scale times the platform's, kept inside [textScaleRange]. */
function clampTextScale(scale: number): number {
  return Number.isFinite(scale) ? Math.min(textScaleRange.max, Math.max(textScaleRange.min, scale)) : 1;
}
/** Added to every text weight when bold text is on, capped at `boldWeightCap`. */
export const boldWeightIncrease = 300;
export const boldWeightCap = 800;

/** Everything a renderer needs, with display settings already applied. */
export interface ResolvedAppearance {
  themeId: string;
  mode: "light" | "dark";
  contrast: "standard" | "high";
  /** Colours for the current mode, after high contrast. */
  color: CompleteModeValues["color"];
  controlColor: CompleteModeValues["controlColor"];
  shadow: CompleteModeValues["shadow"];
  font: CompleteTheme["font"];
  /** Text styles at text scale 1 with bold text applied; renderers apply the text scale curve. */
  type: CompleteTheme["type"];
  tracking: CompleteTheme["tracking"];
  space: CompleteTheme["space"];
  size: CompleteTheme["size"];
  radius: CompleteTheme["radius"];
  controls: CompleteTheme["controls"];
  /** Host multiplier × system text size. */
  textScale: number;
  boldText: boolean;
  reducedMotion: boolean;
  minTouchTarget: number;
}

export interface AppearanceResult {
  resolved: ResolvedAppearance;
  /** The theme in use: the Host's when it passed the check, otherwise `fallbackTheme`. */
  theme: Theme;
  /** Non-empty when something was refused or clamped; report as the `appearance_rejected` diagnostic. */
  problems: AppearanceProblem[];
}

export interface ResolveAppearanceOptions {
  system?: SystemAppearance;
  platform?: AppearancePlatform;
  /** Kept when the Host gives a theme that fails the check: the theme in use before. Without it, the neutral preset. Not used when no theme is given. */
  fallbackTheme?: Theme;
}

/** High contrast (§5.3): secondary text takes the text colour, accent and button text reach 7:1, outlines 4.5:1. */
export function highContrastColours(values: CompleteModeValues, mode: "light" | "dark"): CompleteModeValues {
  const c = values.color;
  const solid = solidColours(c);
  const given = values.highContrastColor;
  const direction = mode === "light" ? -1 : 1;
  const textVariant = given.textVariant ?? c.text;
  const accent = given.accent ?? adjustForContrast(solid.accent, [solid.surface, solid.surfaceVariant, solid.onAccent], minimumHighContrast, direction);
  let onAccent = given.onAccent ?? c.onAccent;
  if (given.onAccent === undefined && contrastRatio(over(onAccent, accent), accent) < minimumHighContrast) {
    onAccent = contrastRatio("#FFFFFF", accent) >= contrastRatio("#000000", accent) ? "#FFFFFF" : "#000000";
  }
  const outline = given.outline ?? adjustForContrast(solid.outline, [solid.surface], minimumContrast, direction);
  const control = values.controlColor;
  return {
    ...values,
    color: { ...c, textVariant, accent, onAccent, outline },
    controlColor: {
      ...control,
      stroke: textVariant,
      tabText: textVariant,
      active: accent,
      onActive: onAccent,
      thumbFill: control.thumbFill === control.active ? accent : control.thumbFill,
      tabIndicator: control.tabIndicator === c.accent ? accent : control.tabIndicator,
    },
  };
}

function boldType(type: CompleteTheme["type"]): CompleteTheme["type"] {
  return Object.fromEntries(Object.entries(type).map(([role, value]) => [
    role, { ...value, weight: Math.min(boldWeightCap, value.weight + boldWeightIncrease) },
  ])) as CompleteTheme["type"];
}

/** Combine the Host's appearance with the system settings. Never throws; refused values are reported in `problems`. */
export function resolveAppearance(appearance: Appearance = {}, options: ResolveAppearanceOptions = {}): AppearanceResult {
  const system = options.system ?? {};
  const platform = options.platform ?? "web";
  const problems: AppearanceProblem[] = [];

  // No theme given (never set, or taken away) means the default; the theme kept from before stands
  // in only for a theme that was given and refused.
  let theme = themePresets.neutral as Theme;
  if (appearance.theme !== undefined) {
    theme = options.fallbackTheme ?? theme;
    const checked = checkTheme(appearance.theme);
    const themeProblems = checked.map((problem) => ({
      ...problem,
      path: problem.path ? `theme.${problem.path}` : "theme",
      ...(problem.against === undefined ? {} : { against: `theme.${problem.against}` }),
    }));
    // An unknown field (a token from a newer version) is ignored with a warning; anything else refuses the theme.
    if (!checked.some(refusesTheme)) theme = withoutUnknownFields(appearance.theme, checked);
    problems.push(...themeProblems);
  }

  const mode = appearance.colorMode === "light" || appearance.colorMode === "dark"
    ? appearance.colorMode
    : system.dark ? "dark" : "light";
  const contrast = appearance.contrast === "standard" || appearance.contrast === "high"
    ? appearance.contrast
    : system.highContrast ? "high" : "standard";

  let hostScale = 1;
  if (appearance.textScale !== undefined) {
    if (typeof appearance.textScale !== "number" || !Number.isFinite(appearance.textScale)) {
      problems.push({ path: "textScale", code: "type" });
    } else {
      hostScale = Math.min(textScaleRange.max, Math.max(textScaleRange.min, appearance.textScale));
      if (hostScale !== appearance.textScale) problems.push({ path: "textScale", code: "range" });
    }
  }
  let hostTouch = 0;
  if (appearance.minTouchTarget !== undefined) {
    if (typeof appearance.minTouchTarget !== "number" || !Number.isFinite(appearance.minTouchTarget)) {
      problems.push({ path: "minTouchTarget", code: "type" });
    } else {
      hostTouch = Math.min(160, Math.max(0, appearance.minTouchTarget));
      if (hostTouch !== appearance.minTouchTarget) problems.push({ path: "minTouchTarget", code: "range" });
    }
  }

  const complete = completeTheme(theme);
  const standard = complete[mode];
  const values = contrast === "high" ? highContrastColours(standard, mode) : standard;
  const boldText = appearance.boldText ?? system.boldText ?? false;
  const minTouchTarget = Math.max(hostTouch, complete.size.minTouchTarget, touchTargetFloor[platform]);

  return {
    theme,
    problems,
    resolved: {
      themeId: complete.id,
      mode,
      contrast,
      color: values.color,
      controlColor: values.controlColor,
      shadow: values.shadow,
      font: complete.font,
      type: boldText ? boldType(complete.type) : complete.type,
      tracking: complete.tracking,
      space: complete.space,
      size: { ...complete.size, minTouchTarget },
      radius: complete.radius,
      controls: complete.controls,
      textScale: clampTextScale(hostScale * (system.textScale ?? 1)),
      boldText,
      reducedMotion: appearance.reducedMotion === true || system.reducedMotion === true,
      minTouchTarget,
    },
  };
}
