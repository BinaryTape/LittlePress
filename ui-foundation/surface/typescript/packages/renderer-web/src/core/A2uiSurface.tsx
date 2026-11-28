import { forwardRef } from "react";
import {
  A2uiSurface as FoundationA2uiSurface,
  type A2uiSurfaceHandle,
  composeRendererRegistries,
  foundationRendererRegistry,
  type A2uiSurfaceProps as FoundationA2uiSurfaceProps,
} from "./runtime.tsx";
import { rendererStylePacks } from "./fullTheme.ts";
import { rendererCatalog } from "./catalog/catalog-index.generated.ts";
import { semanticRendererRegistry } from "./components.full.tsx";

export const rendererRegistry = composeRendererRegistries(
  foundationRendererRegistry,
  semanticRendererRegistry,
);

export const rendererPrintMetadata = Object.freeze(Object.fromEntries(
  rendererCatalog.map((entry) => [entry.component, { printMode: entry.printSize?.mode }]),
));

export type A2uiSurfaceProps = Omit<FoundationA2uiSurfaceProps, "registry" | "stylePacks" | "componentMetadata">;

/**
 * Complete composition root: Foundation runtime plus every public component. A `ref`
 * reaches Foundation's `A2uiSurfaceHandle` unchanged.
 */
export const A2uiSurface = forwardRef<A2uiSurfaceHandle, A2uiSurfaceProps>(function A2uiSurface(props, ref) {
  return (
    <FoundationA2uiSurface
      {...props}
      ref={ref}
      registry={rendererRegistry}
      stylePacks={rendererStylePacks}
      componentMetadata={rendererPrintMetadata}
    />
  );
});
