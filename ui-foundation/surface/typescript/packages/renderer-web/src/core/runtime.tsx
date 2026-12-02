export { A2uiSurface, A2uiPageFrame, type A2uiSurfaceProps, type A2uiPageFrameProps } from "./FoundationA2uiSurface.tsx";
export type { A2uiLocateOptions, A2uiSurfaceHandle } from "../report/locate.ts";
export { LucideIcon, lucideIconNames, isLucideIconName, type LucideIconName, type LucideIconProps } from "./LucideIcon.tsx";
export { CoreMedia, readMediaValue, type CoreMediaProps, type CoreMediaValue } from "./CoreMedia.tsx";
export {
  RenderComponent,
  UnsupportedComponent,
  foundationRendererRegistry,
  renderChildren,
} from "./registry.tsx";
export {
  actionHandler,
  childContext,
  composeRendererRegistries,
  knownComponentsForRegistry,
  maxRenderDepth,
  readFallback,
  resolveAction,
  RendererRegistryCollisionError,
  type A2uiInputChange,
  type A2uiInputChangeHandler,
  type A2uiInputValue,
  type ComponentFallback,
  type ComponentRenderer,
  type FallbackStrategy,
  type LayoutRenderMode,
  type MapAdapterProps,
  type MapAdapterRenderer,
  type MapPlace,
  type MapPlaceGroup,
  type RenderContext,
  type RendererRegistry,
  type ResolvedAction,
  type SurfaceImageLoader,
} from "./context.ts";
export {
  HostComponentNameError,
  hostComponentNamePattern,
  hostComponentRegistry,
  isHostComponentName,
  type HostComponentErrorHandler,
  type HostComponentErrorInfo,
  type HostComponentRenderer,
  type HostComponentRenderers,
  type HostComponentRenderProps,
} from "./hostComponents.ts";
export {
  measurePrintPage,
  observePrintSlot,
  validateSlotAllocation,
  type PrintPageFitReport,
  type PrintPartFitReport,
  type PrintPartPolicy,
  type SlotFitReport,
} from "../page/printFit.ts";

export type { ActionOutcome, ActionInvocation, A2uiActionHandler } from "../controls/actionDispatch.ts";
