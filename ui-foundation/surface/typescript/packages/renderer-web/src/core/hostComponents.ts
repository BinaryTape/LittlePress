/**
 * Host component extension: a Host draws its own declared `host:<org>.<name>` components
 * natively inside a LittlePress surface. The generation service has already validated each
 * node's props against the Host's declared schema and its actions against the declared
 * action names; this module only resolves bindings and hands the Host a click handler per
 * action that still travels through the surface's normal action channel.
 */
import { Component, createElement, type ReactNode } from "react";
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
import { isRecord, type A2uiComponent } from "./messages.ts";
import { surfaceIsStreaming } from "../controls/actionDispatch.ts";

/** Same rule as the contract's `HOST_COMPONENT_NAME_PATTERN`. */
export const hostComponentNamePattern = /^host:[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,47}$/;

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
};

export type HostComponentRenderer = (props: HostComponentRenderProps) => ReactNode;
export type HostComponentRenderers = Readonly<Record<string, HostComponentRenderer>>;

export class HostComponentNameError extends Error {
  readonly componentNames: readonly string[];

  constructor(componentNames: readonly string[]) {
    super(`Host component names must match host:<org>.<name>: ${componentNames.join(", ")}`);
    this.name = "HostComponentNameError";
    this.componentNames = componentNames;
  }
}

/** The text (or nothing) a client draws for a node it cannot draw itself. */
export function renderComponentFallback(component: A2uiComponent): ReactNode | undefined {
  const fallback = readFallback(component);
  if (!fallback) return undefined;
  if (fallback.strategy === "hide") return null;
  if (fallback.strategy === "replace_with_text" && fallback.text) {
    return createElement("p", {
      className: "lp-body a2ui-host-fallback",
      "data-a2ui-component": component.component,
    }, fallback.text);
  }
  return undefined;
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

type BoundaryProps = { fallback: ReactNode; children?: ReactNode };

/** A Host renderer that throws falls back to the declared text instead of blanking the surface. */
class HostComponentBoundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function hostRenderer(name: string, render: HostComponentRenderer): ComponentRenderer {
  return (component, context) => {
    const props: HostComponentRenderProps = {
      id: component.id,
      name,
      props: resolvedProps(component, context),
      actions: boundActions(component, context),
      streaming: surfaceIsStreaming(context.state),
    };
    return createElement(
      HostComponentBoundary,
      { fallback: renderComponentFallback(component) ?? null },
      createElement(render, props),
    );
  };
}

/**
 * Turns the Host's `name -> renderer` map into a renderer registry. Every name must be in the
 * `host:` namespace, so a Host can never replace a catalog component.
 */
export function hostComponentRegistry(renderers: HostComponentRenderers): RendererRegistry {
  const invalid = Object.keys(renderers).filter((name) => !hostComponentNamePattern.test(name)).sort();
  if (invalid.length) throw new HostComponentNameError(invalid);
  return Object.freeze(Object.fromEntries(
    Object.entries(renderers).map(([name, render]) => [name, hostRenderer(name, render)]),
  ));
}

/** The base registry plus the Host's components; a collision throws. */
export function withHostComponents(registry: RendererRegistry, renderers?: HostComponentRenderers): RendererRegistry {
  if (!renderers || Object.keys(renderers).length === 0) return registry;
  return composeRendererRegistries(registry, hostComponentRegistry(renderers));
}
