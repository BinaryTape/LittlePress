/** Complete DOM-free A2UI runtime for every public LittlePress component. */
export * from "./core/foundation.ts";
export {
  rendererCatalogId,
  rendererCatalogVersion,
  rendererProtocolVersion,
  rendererSpecVersion,
} from "./core/catalog/catalog-index.generated.ts";
export {
  rendererStylePacks,
  resolveRendererMode,
  resolveStylePack,
  type RendererMode,
  type RendererStylePack,
} from "./core/fullTheme.ts";
export {
  checkTheme,
  completeTheme,
  contrastPairs,
  minimumContrast,
  minimumHighContrast,
  refusesTheme,
  solidColours,
  themeSchema,
  type AppearanceProblem,
  type CompleteTheme,
  type Theme,
  type ThemeColours,
  type ThemeControls,
  type ThemeModeValues,
} from "./core/appearance/theme.ts";
export { contrastRatio } from "./core/appearance/colour.ts";
export { appearanceCssVariables, appearanceDataAttributes, systemFontStacks, textSizedFactor } from "./core/appearance/css.ts";
export { scaleTextSize } from "./core/appearance/textScale.ts";
export { aegisAppearance, type AegisAppearanceValues } from "./core/appearance/aegis.ts";
export { themePresets, type ThemePresetId } from "./core/appearance/presets.generated.ts";
export {
  boldWeightCap,
  boldWeightIncrease,
  highContrastColours,
  resolveAppearance,
  textScaleRange,
  touchTargetFloor,
  type Appearance,
  type AppearancePlatform,
  type AppearanceResult,
  type ResolveAppearanceOptions,
  type ResolvedAppearance,
  type SystemAppearance,
} from "./core/appearance/resolve.ts";

import {
  applyMessages as applyFoundationMessages,
  createEmptyA2uiState,
  foundationKnownComponents,
  listUnsupportedComponents as listFoundationUnsupportedComponents,
  readA2uiSurfaceState as readFoundationA2uiSurfaceState,
  summarizeA2uiState as summarizeFoundationA2uiState,
  createSurfaceStream as createFoundationSurfaceStream,
  type A2uiMessage,
  type A2uiSurfaceState,
  type ApplyMessagesOptions,
  type SurfaceStream,
} from "./core/foundation.ts";
import { coveredComponentIds } from "./core/coverage.ts";
import { hostComponentNamePattern } from "./core/hostComponentNames.ts";
import type { HostComponentRenderers } from "./core/hostComponents.ts";


const rendererKnownComponents: ReadonlySet<string> = new Set([
  ...foundationKnownComponents,
  ...coveredComponentIds,
]);

/** Fold messages with the complete public component set as the default. */
export function applyMessages(
  state: A2uiSurfaceState,
  messages: readonly A2uiMessage[],
  options: ApplyMessagesOptions = {},
): A2uiSurfaceState {
  return applyFoundationMessages(state, messages, {
    ...options,
    knownComponents: options.knownComponents ?? rendererKnownComponents,
  });
}

export function readA2uiSurfaceState(
  input: unknown,
  extraMessages: readonly A2uiMessage[] = [],
): A2uiSurfaceState | null {
  return readFoundationA2uiSurfaceState(input, extraMessages, { knownComponents: rendererKnownComponents });
}

export function readA2uiSurfaceStateFromMessages(
  messages: readonly A2uiMessage[],
): A2uiSurfaceState | null {
  if (messages.length === 0) return null;
  return applyMessages(createEmptyA2uiState(), messages);
}

/** The public component set plus the Host's registered `host:<org>.<name>` components. */
function knownComponentsWith(hostComponents?: HostComponentRenderers): ReadonlySet<string> {
  const names = Object.entries(hostComponents ?? {})
    .filter(([name, renderer]) => typeof renderer === "function" && hostComponentNamePattern.test(name))
    .map(([name]) => name);
  return names.length ? new Set([...rendererKnownComponents, ...names]) : rendererKnownComponents;
}

/**
 * A snapshot-then-updates stream with the complete public component set as the default. Pass
 * the same `hostComponents` as the surface so registered Host components count as known.
 */
export function createSurfaceStream(
  options: ApplyMessagesOptions & { hostComponents?: HostComponentRenderers } = {},
): SurfaceStream {
  const { hostComponents, ...rest } = options;
  return createFoundationSurfaceStream({
    ...rest,
    knownComponents: rest.knownComponents ?? knownComponentsWith(hostComponents),
  });
}

/** Component names in `state` this renderer cannot draw; registered Host components are drawable. */
export function listUnsupportedComponents(
  state: A2uiSurfaceState,
  hostComponents?: HostComponentRenderers,
): string[] {
  return listFoundationUnsupportedComponents(state, knownComponentsWith(hostComponents));
}

export function summarizeA2uiState(state: A2uiSurfaceState | null) {
  return summarizeFoundationA2uiState(state, rendererKnownComponents);
}
