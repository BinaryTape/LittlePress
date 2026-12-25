import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";

import { appearanceCssVariables, appearanceDataAttributes, printCssVariables, systemFontStacks } from "./css.ts";
import { resolveAppearance, type Appearance, type AppearanceResult, type ResolvedAppearance, type SystemAppearance } from "./resolve.ts";
import type { AppearanceProblem, Theme } from "./theme.ts";

/** Receives what was refused or clamped; the `appearance_rejected` diagnostic. */
export type AppearanceProblemHandler = (problems: readonly AppearanceProblem[]) => void;

type AppearanceContextValue = { appearance: Appearance; onProblems?: AppearanceProblemHandler };

const AppearanceContext = createContext<AppearanceContextValue>({ appearance: {} });

export type LittlePressAppearanceProps = Appearance & {
  children?: ReactNode;
  /** Called with every refused or clamped value. Without it the problems are logged with `console.error`. */
  onProblems?: AppearanceProblemHandler;
};

function defined(appearance: Appearance): Appearance {
  return Object.fromEntries(Object.entries(appearance).filter(([, value]) => value !== undefined)) as Appearance;
}

/**
 * Sets how every LittlePress surface inside it looks. Nest it to change part of the page; an inner
 * one only needs the settings it changes. Changing any setting redraws in place: drafts, selections
 * and running programs are kept.
 */
export function LittlePressAppearance({ children, onProblems, ...appearance }: LittlePressAppearanceProps) {
  const outer = useContext(AppearanceContext);
  const { theme, colorMode, textScale, contrast, boldText, reducedMotion, minTouchTarget } = appearance;
  const value = useMemo<AppearanceContextValue>(() => ({
    appearance: { ...outer.appearance, ...defined({ theme, colorMode, textScale, contrast, boldText, reducedMotion, minTouchTarget }) },
    onProblems: onProblems ?? outer.onProblems,
  }), [outer, onProblems, theme, colorMode, textScale, contrast, boldText, reducedMotion, minTouchTarget]);
  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

const queries = {
  dark: "(prefers-color-scheme: dark)",
  highContrast: "(prefers-contrast: more)",
  reducedMotion: "(prefers-reduced-motion: reduce)",
} as const;

let fontProbe: HTMLElement | undefined;

/**
 * The browser's own text size, read from a hidden element sized `medium`. Unlike the root font
 * size it ignores the page's `html { font-size }`, so a Host stylesheet with `62.5%` does not shrink
 * the cards.
 */
function browserDefaultFontSize(): number {
  const document = window.document;
  if (!document.body) return 0;
  if (!fontProbe || !fontProbe.isConnected) {
    fontProbe = document.createElement("span");
    fontProbe.setAttribute("aria-hidden", "true");
    fontProbe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;font-size:medium;";
    document.body.appendChild(fontProbe);
  }
  const size = Number.parseFloat(window.getComputedStyle(fontProbe).fontSize);
  return Number.isFinite(size) ? size : 0;
}

function readSystem(): string {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "{}";
  const defaultSize = browserDefaultFontSize();
  const system: SystemAppearance = {
    dark: window.matchMedia(queries.dark).matches,
    highContrast: window.matchMedia(queries.highContrast).matches,
    reducedMotion: window.matchMedia(queries.reducedMotion).matches,
    // The browser's text size setting; 16px is the default.
    textScale: defaultSize > 0 ? defaultSize / 16 : 1,
  };
  return JSON.stringify(system);
}

function subscribeSystem(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const lists = Object.values(queries).map((query) => window.matchMedia(query));
  for (const list of lists) list.addEventListener("change", onChange);
  window.addEventListener("resize", onChange);
  return () => {
    for (const list of lists) list.removeEventListener("change", onChange);
    window.removeEventListener("resize", onChange);
  };
}

/** The platform's colour scheme, contrast, motion and text size settings; follows changes. */
export function useSystemAppearance(): SystemAppearance {
  const snapshot = useSyncExternalStore(subscribeSystem, readSystem, () => "{}");
  return useMemo(() => JSON.parse(snapshot) as SystemAppearance, [snapshot]);
}

/**
 * Resolve the surrounding appearance with optional overrides. A refused theme keeps the last theme
 * that passed, so switching to a broken theme never blanks the screen.
 */
export function useAppearanceResult(overrides: Appearance = {}): AppearanceResult {
  const { appearance, onProblems } = useContext(AppearanceContext);
  const system = useSystemAppearance();
  const lastTheme = useRef<Theme | undefined>(undefined);
  const merged = { ...appearance, ...defined(overrides) };
  const result = useMemo(
    () => resolveAppearance(merged, { system, platform: "web", fallbackTheme: lastTheme.current }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [system, merged.theme, merged.colorMode, merged.textScale, merged.contrast, merged.boldText, merged.reducedMotion, merged.minTouchTarget],
  );
  lastTheme.current = result.theme;
  const reported = useRef("");
  useEffect(() => {
    const key = JSON.stringify(result.problems);
    if (key === reported.current) return;
    reported.current = key;
    if (result.problems.length === 0) return;
    if (onProblems) onProblems(result.problems);
    else console.error("LittlePress appearance_rejected", result.problems);
  }, [result.problems, onProblems]);
  return result;
}

/** The resolved appearance, and the attributes and CSS variables an `.a2ui-surface` root draws from. */
export function useSurfaceAppearance(overrides?: Appearance) {
  const result = useAppearanceResult(overrides);
  const appearance = result.resolved;
  const style = useMemo(() => ({ ...appearanceCssVariables(result.resolved), ...printCssVariables(result) }) as CSSProperties, [result]);
  return { appearance, attributes: { ...appearanceDataAttributes(appearance), "data-pack": appearance.themeId, style } };
}

export type LittlePressAppearanceValues = ResolvedAppearance & {
  /** The same CSS custom properties a surface sets, for the Host's own elements (`style={cssVariables}`). */
  cssVariables: Record<string, string>;
};

/** The resolved appearance for the Host's own screens: colours, text styles and sizes already computed. */
export function useLittlePressAppearance(): LittlePressAppearanceValues {
  const { resolved } = useAppearanceResult();
  return useMemo(() => ({ ...resolved, cssVariables: { ...systemFontStacks, ...appearanceCssVariables(resolved) } }), [resolved]);
}
