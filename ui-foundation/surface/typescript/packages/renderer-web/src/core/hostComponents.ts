/**
 * Host component extension: a Host draws its own declared `host:<org>.<name>` components
 * natively inside a LittlePress surface. The generation service has already validated each
 * node's props against the Host's declared schema and its actions against the declared
 * action names; this module only resolves bindings and hands the Host a click handler per
 * action that still travels through the surface's normal action channel.
 */
import { Component, createElement, useMemo, useRef, type ErrorInfo, type ReactNode } from "react";
import { resolveValue } from "./binding.ts";
import {
  actionHandler,
  composeRendererRegistries,
  readFallback,
  type ActionClickHandler,
  type ComponentRenderer,
  type RenderContext,
  type RendererRegistry,
} from "./context.ts";
import { accessibilityLabel, withFallback } from "./component-support.tsx";
import { isRecord, type A2uiComponent } from "./messages.ts";
import { surfaceIsStreaming } from "../controls/actionDispatch.ts";

import { hostComponentNamePattern } from "./hostComponentNames.ts";

export { hostComponentNamePattern, isHostComponentName } from "./hostComponentNames.ts";

export type HostComponentRenderProps = {
  /** The component id inside the surface. */
  id: string;
  /** The declared `host:<org>.<name>` name. */
  name: string;
  /** Props with data bindings resolved against the surface data model (or the current row). */
  props: Readonly<Record<string, unknown>>;
  /**
   * One handler per action the node binds, keyed by the declared action name. Only event
   * actions whose event name equals their key are passed; anything else is dropped.
   */
  actions: Readonly<Record<string, ActionClickHandler>>;
  /** True while the surface is still streaming: draw, but do not act yet. */
  streaming: boolean;
  /** The node's resolved `accessibility.label`, for the Host to put on its root element. */
  accessibilityLabel?: string;
};

export type HostComponentRenderer = (props: HostComponentRenderProps) => ReactNode;
export type HostComponentRenderers = Readonly<Record<string, HostComponentRenderer | undefined>>;

export type HostComponentErrorInfo = {
  /** The component id inside the surface. */
  id: string;
  /** The declared `host:<org>.<name>` name. */
  name: string;
  /** React's component stack for the throw, when React provides one. */
  componentStack?: string | null;
};

/** Told when a Host renderer throws; the node shows its fallback until its props change. */
export type HostComponentErrorHandler = (error: unknown, info: HostComponentErrorInfo) => void;

export class HostComponentNameError extends Error {
  readonly componentNames: readonly string[];

  constructor(componentNames: readonly string[]) {
    super(`Host component names must match host:<org>.<name>: ${componentNames.join(", ")}`);
    this.name = "HostComponentNameError";
    this.componentNames = componentNames;
  }
}

/**
 * What a client draws for a Host node it cannot draw: the catalog's own `fallback` markup
 * (`withFallback`), or `undefined` when the node declares no fallback.
 */
export function renderComponentFallback(component: A2uiComponent): ReactNode | undefined {
  if (!readFallback(component)) return undefined;
  return withFallback(component, false, null);
}

function resolvedProps(component: A2uiComponent, context: RenderContext): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  if (!isRecord(component.props)) return props;
  for (const [key, value] of Object.entries(component.props)) {
    const resolved = resolveValue(value, context.binding, context.valueFunctions);
    if (resolved !== undefined) props[key] = resolved;
  }
  return Object.freeze(props);
}

function boundActions(component: A2uiComponent, context: RenderContext): Record<string, ActionClickHandler> {
  const actions: Record<string, ActionClickHandler> = {};
  if (!isRecord(component.actions)) return actions;
  for (const [name, action] of Object.entries(component.actions)) {
    if (!isRecord(action) || !isRecord(action.event) || action.event.name !== name) continue;
    const handler = actionHandler(action, component, context, {}, name);
    if (handler) actions[name] = handler;
  }
  return Object.freeze(actions);
}

type BoundaryProps = {
  fallback: ReactNode;
  /** Changes when the resolved props change; a failed boundary then tries the renderer again. */
  resetKey: string;
  /** Retries when streaming finishes, even if the resolved props did not change. */
  streaming: boolean;
  /** Retries when the Host passes a new renderer function. */
  renderer: HostComponentRenderer;
  info: Omit<HostComponentErrorInfo, "componentStack">;
  onError?: HostComponentErrorHandler;
  children?: ReactNode;
};

/**
 * A Host renderer that throws falls back to the declared text instead of blanking the surface.
 * While streaming, a bound prop may not have arrived yet, so new props, streaming completion, or
 * a replacement renderer get a fresh attempt.
 */
class HostComponentBoundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, errorInfo: ErrorInfo): void {
    this.props.onError?.(error, { ...this.props.info, componentStack: errorInfo.componentStack });
  }

  override componentDidUpdate(previous: BoundaryProps): void {
    if (
      this.state.failed &&
      (previous.resetKey !== this.props.resetKey ||
        previous.streaming !== this.props.streaming ||
        previous.renderer !== this.props.renderer)
    ) {
      this.setState({ failed: false });
    }
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

type HostComponentViewProps = { render: HostComponentRenderer; renderProps: HostComponentRenderProps };

/**
 * The one stable element type every Host node renders through. The Host's function is called,
 * never used as a component type, so a new function identity (an inline map) does not remount.
 */
function HostComponentView({ render, renderProps }: HostComponentViewProps): ReactNode {
  return render(renderProps);
}

function propsKey(props: Readonly<Record<string, unknown>>): string {
  try {
    return JSON.stringify(props);
  } catch {
    return "";
  }
}

/** `lookup` returns the Host's current renderer for a name, so the registry can stay memoized. */
function hostRenderer(
  name: string,
  lookup: (name: string) => HostComponentRenderer | undefined,
  onError?: () => HostComponentErrorHandler | undefined,
): ComponentRenderer {
  return (component, context) => {
    const render = lookup(name);
    const fallback = renderComponentFallback(component) ?? null;
    if (!render) return fallback;
    const label = accessibilityLabel(component, context);
    const renderProps: HostComponentRenderProps = {
      id: component.id,
      name,
      props: resolvedProps(component, context),
      actions: boundActions(component, context),
      streaming: surfaceIsStreaming(context.state),
      ...(label === undefined ? {} : { accessibilityLabel: label }),
    };
    return createElement(
      HostComponentBoundary,
      {
        fallback,
        resetKey: propsKey(renderProps.props),
        streaming: renderProps.streaming,
        renderer: render,
        info: { id: component.id, name },
        onError: onError?.(),
      },
      createElement(HostComponentView, { render, renderProps }),
    );
  };
}

/**
 * Turns the Host's `name -> renderer` map into a renderer registry. Every name must be in the
 * `host:` namespace, so a Host can never replace a catalog component.
 */
export function hostComponentRegistry(
  renderers: HostComponentRenderers,
  onError?: HostComponentErrorHandler,
): RendererRegistry {
  const defined = Object.entries(renderers).filter(
    (entry): entry is [string, HostComponentRenderer] => typeof entry[1] === "function",
  );
  const invalid = defined
    .map(([name]) => name)
    .filter((name) => !hostComponentNamePattern.test(name))
    .sort();
  if (invalid.length) throw new HostComponentNameError(invalid);
  return Object.freeze(Object.fromEntries(
    defined.map(([name]) => [name, hostRenderer(name, (key) => renderers[key], () => onError)]),
  ));
}

/** The base registry plus the Host's components; a collision throws. */
export function withHostComponents(
  registry: RendererRegistry,
  renderers?: HostComponentRenderers,
  onError?: HostComponentErrorHandler,
): RendererRegistry {
  if (!renderers) return registry;
  const hostRegistry = hostComponentRegistry(renderers, onError);
  if (Object.keys(hostRegistry).length === 0) return registry;
  return composeRendererRegistries(registry, hostRegistry);
}

/**
 * The surface's registry with the Host's components, rebuilt only when the base registry or
 * the set of Host names changes. Each render reads the latest renderer and `onError`, so an
 * inline `hostComponents` map neither rebuilds the registry nor remounts Host components.
 * Names outside `host:<org>.<name>` are skipped (their nodes draw the fallback) and logged once
 * here, so a bad name never takes the surface down; a collision with the base registry throws.
 */
export function useHostComponentRegistry(
  registry: RendererRegistry,
  renderers?: HostComponentRenderers,
  onError?: HostComponentErrorHandler,
): RendererRegistry {
  const latest = useRef({ renderers, onError });
  latest.current = { renderers, onError };
  const names = renderers
    ? Object.entries(renderers)
        .filter(([, renderer]) => typeof renderer === "function")
        .map(([name]) => name)
        .sort()
        .join("\n")
    : "";
  return useMemo(() => {
    if (!names) return registry;
    const all = names.split("\n");
    const valid = all.filter((name) => hostComponentNamePattern.test(name));
    if (valid.length !== all.length) {
      console.error(new HostComponentNameError(all.filter((name) => !valid.includes(name))));
    }
    if (!valid.length) return registry;
    const lookup = (name: string) => latest.current.renderers?.[name];
    const errorHandler = () => latest.current.onError;
    return composeRendererRegistries(registry, Object.freeze(Object.fromEntries(
      valid.map((name) => [name, hostRenderer(name, lookup, errorHandler)]),
    )));
  }, [registry, names]);
}
