/**
 * Render-time plumbing shared by every component renderer: the binding context
 * for the row currently being drawn, the action channel, and the guards that
 * keep a malformed component graph from hanging the browser.
 */
import type { ReactNode } from "react";
import {
  isRecord,
  isDataBinding,
  isFunctionCall,
  type A2uiAction,
  type A2uiComponent,
  type A2uiJsonObject,
} from "./messages.ts";
import { readBindingPointer, resolveValue, type BindingContext, type ValueFunction } from "./binding.ts";
import type { A2uiSurfaceState } from "./state.ts";
import { formKeyOf } from "../controls/inputDrafts.ts";
import { surfaceIsStreaming, type ActionSession } from "../controls/actionDispatch.ts";

/** What the host receives when the user triggers a component action. */
export type ResolvedAction = {
  /** `event` is a Host business action (local or remote); `functionCall` is a catalog client effect. */
  kind: "event" | "functionCall";
  /** Event name, or client function name. */
  name: string;
  /** Event context with bindings resolved, or the function's resolved args. */
  payload: A2uiJsonObject;
  /** LittlePress action policy resolved separately from the business payload. */
  metadata: A2uiJsonObject;
  surfaceId: string | null;
  componentId: string;
  component: string;
  /** Stable identity declared by this component or its nearest row template; never an index. */
  itemId?: string;
  /**
   * Which of a component's several actions this is, when it has more than one of the same
   * kind and name: a link span's path in the props, such as `content/5`.
   */
  actionKey?: string;
};

/** A host may complete an action immediately or report asynchronous completion. */
export type ResolvedActionCallback = (action: ResolvedAction) => void | Promise<void>;
export type ActionClickHandler = (() => void) & { disabled?: boolean; pending?: boolean };

export type A2uiInputValue = string | number | boolean | string[];

export type A2uiInputChange = {
  surfaceId: string | null;
  componentId: string;
  component: string;
  fieldId: string;
  path: string;
  value: A2uiInputValue;
  valid: boolean;
  errorCode: string | null;
  /** Stable identity of the nearest row, when the rendered field has one. */
  itemId?: string;
};

export type A2uiInputChangeHandler = (change: A2uiInputChange) => void;

/**
 * What a form tells its fields. A field the user has not changed keeps its local message to
 * itself until the form refuses a submit (`showErrors`), so an untouched field is never shown
 * as an error early; its native validity is set all along.
 */
export type FormFeedback = {
  showErrors: boolean;
  /** Draft keys (`renderedFieldKey`) of the fields the user has changed. */
  touched: ReadonlySet<string>;
  touch: (key: string) => void;
};

/**
 * How layout containers materialize. "print" = fixed page in points, absolute
 * slots, plan-driven type scale; "flow" = the same components as one scrolling
 * column, print geometry ignored. Semantic components render identically.
 */
export type LayoutRenderMode = "print" | "flow";

export type AegisBlockRenderProps = {
  componentId: string;
  artifact: A2uiJsonObject;
  fallbackText: string;
  maxHeight?: number;
};

export type AegisBlockRenderer = (props: AegisBlockRenderProps) => ReactNode;

/** How a Host's save ended: `cancelled` when the user backed out, which is not an error. */
export type SaveFileResult = "saved" | "cancelled";

/**
 * Saves a file an `LPDownload_Default` wrote on the device: its cleaned `name` (with the
 * format's extension), `mime` (`text/csv;charset=utf-8` or `application/json`) and bytes.
 * Resolve with `cancelled` when the user backs out (nothing is shown), with `saved` or nothing
 * once it is saved, and reject when it fails (the button shows an error).
 */
export type SaveFileHandler = (name: string, mime: string, bytes: Uint8Array) =>
  void | SaveFileResult | Promise<void | SaveFileResult>;

/** Host-supplied image loader returning a displayable src (e.g. blob/data URL) or null. */
export type SurfaceImageLoader = (url: string) => Promise<string | null> | string | null;

export type MapPlace = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  address?: string;
  day?: string | number;
  order?: number;
  url?: string;
};

export type MapPlaceGroup = {
  key: string;
  label: string | null;
  places: readonly MapPlace[];
};

export type MapAdapterProps = {
  componentId: string;
  title?: string;
  places: readonly MapPlace[];
  groups: readonly MapPlaceGroup[];
  connectRoute: boolean;
  selectedPlaceId: string | null;
  onSelectPlace: (placeId: string | null) => void;
  onOpenUrl?: (place: MapPlace) => void;
  onFail: (reason?: string) => void;
};

export type MapAdapterRenderer = (props: MapAdapterProps) => ReactNode;

export type RenderContext = {
  state: A2uiSurfaceState;
  registry: RendererRegistry;
  componentMetadata?: Readonly<Record<string, { printMode?: string }>>;
  binding: BindingContext;
  /** Identity resolved from the nearest row template's itemId binding. */
  itemId?: string;
  /**
   * Inside a composed row: a repeated row whose template is not `lp.list-row` (a model-composed
   * `ui-list` row), including its static descendants. Its layout rules and action identity
   * differ from other content; see `docs/architecture/renderer-visual-contract.md`.
   */
  composedRow?: boolean;
  /** The id of the template component a composed row repeats: only that root may be tappable (R7). */
  composedRowRoot?: string;
  valueFunctions?: Readonly<Record<string, ValueFunction>>;
  onAction: ResolvedActionCallback;
  /** Handles renderer-local actions (`toggleLocalFlag`, `setValue`, `copyText`); returns true when handled. */
  onLocalAction?: (action: ResolvedAction) => boolean;
  /** Optional Host renderer for inline `LPAegisBlock_Default` nodes (keeps Aegis optional). */
  renderAegisBlock?: AegisBlockRenderer;
  /** The Host's save for `LPDownload_Default`; without one the browser downloads the file. */
  saveFile?: SaveFileHandler;
  /** Host-supplied preloaded images keyed by exact HTTPS URL (no network fetches). */
  images?: Readonly<Record<string, string>>;
  /** Optional Host image loader invoked only when interactive and not streaming. */
  imageLoader?: SurfaceImageLoader;
  /** Optional Host map adapter for `LPMap_Default` nodes (SDK ships no vendor map or API key). */
  renderMap?: MapAdapterRenderer;
  /** Component IDs of the first 3 visible Aegis blocks admitted for this surface. */
  admittedAegisBlockIds?: ReadonlySet<string>;
  /** Present only on the explicit-outcome path. */
  actionSession?: ActionSession;
  /** Stable render-tree position from root (e.g. `root/0/1`) so shared templates distinguish each rendered slot. */
  renderPath?: string;
  /** Render locations of ancestors, including their own repeated-row context. */
  actionScopes?: Readonly<Record<string, string>>;
  onInputChange?: A2uiInputChangeHandler;
  /** Set by the enclosing form: which of its fields show their local message yet. */
  form?: FormFeedback;
  /** Fields holding a stale draft (see `reconcileInputDrafts`) keep their values while dependent actions are paused. */
  blockedInputPaths?: ReadonlySet<string>;
  blockedFormKeys?: ReadonlySet<string>;
  /** Resolved by A2uiSurface: explicit prop, else the page's own pageScrollable. */
  layout: LayoutRenderMode;
  depth: number;
  /** Component ids on the current path — a cheap cycle guard. */
  ancestors: readonly string[];
  /**
   * DOM id prefix owned by the mounted surface, used to give locatable headings an id.
   * Null inside repeated rows: a component drawn once per row cannot have one id.
   */
  anchorPrefix?: string | null;
};

/** Depth cap. Real surfaces sit at 3-4; anything deeper is a malformed graph. */
export const maxRenderDepth = 32;

export function childContext(
  context: RenderContext,
  componentId: string,
  itemPointer?: string | null,
  childSlot?: number | string,
): RenderContext {
  const parentPath = context.renderPath ?? "root";
  return {
    ...context,
    depth: context.depth + 1,
    ancestors: [...context.ancestors, componentId],
    renderPath: `${parentPath}/${childSlot ?? componentId}`,
    binding: itemPointer === undefined ? context.binding : { ...context.binding, itemPointer },
    itemId: itemPointer === undefined ? context.itemId : undefined,
    anchorPrefix: itemPointer === undefined ? context.anchorPrefix : null,
  };
}

function resolveContextRecord(value: unknown, context: RenderContext): A2uiJsonObject {
  if (!isRecord(value)) return {};
  const resolved: A2uiJsonObject = {};
  for (const [key, entry] of Object.entries(value)) {
    resolved[key] = resolveValue(entry, context.binding, context.valueFunctions);
  }
  return resolved;
}

function splitActionContext(
  resolved: A2uiJsonObject,
  extraContext: A2uiJsonObject,
): { payload: A2uiJsonObject; metadata: A2uiJsonObject } {
  const metadata = isRecord(resolved._littlepress) ? resolved._littlepress : {};
  const payload = Object.fromEntries(
    Object.entries(resolved).filter(([key]) => key !== "_littlepress"),
  ) as A2uiJsonObject;
  return { payload: { ...payload, ...extraContext }, metadata };
}

/**
 * Turns a catalog `Action` into a host-facing event.
 *
 * `extraContext` is reserved for renderer-owned interaction metadata that the
 * catalog explicitly defines. Business identity always comes from stable data
 * bindings rather than a row index.
 */
export function resolveAction(
  action: unknown,
  component: A2uiComponent,
  context: RenderContext,
  extraContext: A2uiJsonObject = {},
  actionKey?: string,
): ResolvedAction | null {
  if (!isRecord(action)) return null;
  const typed = action as A2uiAction;
  const declaredItemId = component.itemId === undefined
    ? context.itemId
    : resolveValue(component.itemId, context.binding, context.valueFunctions);
  const identity = {
    ...(typeof declaredItemId === "string" && declaredItemId.trim() ? { itemId: declaredItemId } : {}),
    ...(actionKey ? { actionKey } : {}),
  };

  if (isRecord(typed.event) && typeof typed.event.name === "string") {
    const { payload, metadata } = splitActionContext(
      resolveContextRecord(typed.event.context, context),
      extraContext,
    );
    return {
      kind: "event",
      name: typed.event.name,
      payload,
      metadata,
      surfaceId: context.state.surfaceId,
      componentId: component.id,
      component: component.component,
      ...identity,
    };
  }

  if (isRecord(typed.functionCall) && typeof typed.functionCall.call === "string") {
    const { payload, metadata } = splitActionContext(
      resolveContextRecord(typed.functionCall.args, context),
      extraContext,
    );
    return {
      kind: "functionCall",
      name: typed.functionCall.call,
      payload,
      metadata,
      surfaceId: context.state.surfaceId,
      componentId: component.id,
      component: component.component,
      ...identity,
    };
  }

  return null;
}

/**
 * Pause a form's submit while a field inside it holds a stale draft, and any action that
 * reads such a field. Field validity never pauses anything here: a form's submit stops on
 * the browser's constraint validation, and the Host validates every action payload.
 */
export function actionIsBlocked(action: unknown, component: A2uiComponent, context: RenderContext): boolean {
  const paths = context.blockedInputPaths;
  if (["lp.form","LPForm_Default"].includes(component.component) && context.blockedFormKeys?.has(formKeyOf(component.id,context.itemId))) return true;
  if (!isRecord(action) || !paths?.size) return false;
  const record = isRecord(action.event) ? action.event.context : isRecord(action.functionCall) ? action.functionCall.args : null;
  if (!isRecord(record)) return false;
  function readsBlocked(value: unknown): boolean {
    if (isDataBinding(value)) {
      const pointer = readBindingPointer(value,context.binding);
      return pointer !== null && [...paths!].some(path=>pointer===path || path.startsWith(pointer+"/") || pointer.startsWith(path+"/"));
    }
    return isFunctionCall(value) && isRecord(value.args) && Object.values(value.args).some(readsBlocked);
  }
  return Object.entries(record).some(([key,value])=>key!=="_littlepress" && readsBlocked(value));
}

const localActionFunctions = new Set(["toggleLocalFlag", "setValue", "copyText"]);
/** Answer Host events whose row/button affordance is omitted when the Host does not handle them. */
const optionalHostEvents = new Set(["openFile"]);

export function actionHandler(
  action: unknown,
  component: A2uiComponent,
  context: RenderContext,
  extraContext: A2uiJsonObject = {},
  actionKey?: string,
): ActionClickHandler | undefined {
  if (actionIsBlocked(action,component,context)) return undefined;
  const resolved = resolveAction(action, component, context, extraContext, actionKey);
  if (!resolved) return undefined;
  const streaming = surfaceIsStreaming(context.state);
  if (resolved.kind === "functionCall" && localActionFunctions.has(resolved.name) && context.onLocalAction) {
    return Object.assign(() => { if (!streaming) context.onLocalAction?.(resolved); }, { disabled: streaming, pending: false });
  }
  if (context.actionSession) {
    if (resolved.kind === "event" && optionalHostEvents.has(resolved.name) && !context.actionSession.hostAccepts(resolved)) {
      return undefined;
    }
    const disabled = streaming || context.actionSession.blocked(resolved, context);
    return Object.assign(() => { if (!streaming) context.actionSession!.dispatch(resolved, context); }, {
      disabled, pending: context.actionSession.pending(resolved, context),
    });
  }
  if (resolved.kind === "event" && optionalHostEvents.has(resolved.name)) {
    return undefined;
  }
  return Object.assign(() => { if (!streaming) context.onAction(resolved); }, { disabled: streaming, pending: false });
}

export type FallbackStrategy = "hide" | "replace_with_text" | "render_degraded";

export type ComponentFallback = { strategy: FallbackStrategy; text?: string };

/**
 * Reads the catalog's `fallback` property. A2UI v1.0's `ComponentCommon` has no
 * fallback concept (ADR 0004 gap 2), so it is inlined per component in the
 * catalog extension and honored here.
 */
export function readFallback(component: A2uiComponent): ComponentFallback | null {
  const value = component.fallback;
  if (!isRecord(value)) return null;
  const strategy = value.strategy;
  if (strategy !== "hide" && strategy !== "replace_with_text" && strategy !== "render_degraded") return null;
  return { strategy, text: typeof value.text === "string" ? value.text : undefined };
}

export type ComponentRenderer = (component: A2uiComponent, context: RenderContext) => ReactNode;
export type RendererRegistry = Readonly<Record<string, ComponentRenderer>>;

export class RendererRegistryCollisionError extends Error {
  readonly componentNames: readonly string[];

  constructor(componentNames: readonly string[]) {
    super(`Renderer registry collision: ${componentNames.join(", ")}`);
    this.name = "RendererRegistryCollisionError";
    this.componentNames = componentNames;
  }
}

/** Compose independently-owned registries and fail loudly on ambiguous names. */
export function composeRendererRegistries(...registries: readonly RendererRegistry[]): RendererRegistry {
  const composed: Record<string, ComponentRenderer> = {};
  const collisions = new Set<string>();
  for (const registry of registries) {
    for (const [name, renderer] of Object.entries(registry)) {
      if (name in composed) collisions.add(name);
      else composed[name] = renderer;
    }
  }
  if (collisions.size > 0) throw new RendererRegistryCollisionError([...collisions].sort());
  return Object.freeze(composed);
}

export function knownComponentsForRegistry(registry: RendererRegistry): ReadonlySet<string> {
  return new Set(Object.keys(registry));
}
