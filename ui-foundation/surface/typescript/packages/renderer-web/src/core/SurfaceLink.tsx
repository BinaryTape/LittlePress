import type { ReactNode } from "react";
import { isDefaultOpenableLinkUrl, validLinkUrl } from "../answer/hostValues.ts";
import { surfaceIsStreaming } from "../controls/actionDispatch.ts";
import { actionHandler, resolveAction, type RenderContext } from "./context.ts";
import type { A2uiComponent } from "./messages.ts";

export type SurfaceLinkMode = "host" | "default" | "inert";

export function resolveSurfaceLink(
  rawUrl: unknown,
  action: unknown,
  component: A2uiComponent,
  context: RenderContext,
  extraPayload: Record<string, unknown> = {},
  actionKey?: string,
) {
  const safeUrl = validLinkUrl(rawUrl);
  if (!safeUrl) {
    return { mode: "inert" as SurfaceLinkMode, safeUrl: null, activate: undefined };
  }
  const resolved = resolveAction(action, component, context, extraPayload, actionKey);
  const activate = actionHandler(action, component, context, extraPayload, actionKey);
  const hostHandled = Boolean(resolved && context.actionSession?.hostAccepts(resolved));
  if (hostHandled) {
    return { mode: "host" as SurfaceLinkMode, safeUrl, activate };
  }
  if (isDefaultOpenableLinkUrl(safeUrl)) {
    return { mode: "default" as SurfaceLinkMode, safeUrl, activate };
  }
  return { mode: "inert" as SurfaceLinkMode, safeUrl: null, activate: undefined };
}

export type SurfaceLinkProps = {
  url: unknown;
  action: unknown;
  component: A2uiComponent;
  context: RenderContext;
  actionKey: string;
  extraPayload?: Record<string, unknown>;
  className: string;
  children: ReactNode;
  dataAttributes?: Record<string, string | undefined>;
  inertTag?: "fragment" | "div" | "span";
};

/**
 * Unified link opening control across inline spans, citations, entities, and sources:
 * - Rejects executable schemes (`javascript:`, `vbscript:`, `data:`) as inert text/container.
 * - Renders `<button type="button">` (no native `<a href>`) when the Host `actionHandler`
 *   accepts `openUrl`, preventing right-click / middle-click from bypassing Host rejection.
 * - Renders `<a href>` with `noopener,noreferrer` and `referrerPolicy="no-referrer"` on
 *   `http(s)` (and native `<a href>` on `mailto:` / `tel:`) when the Host declines.
 */
export function renderSurfaceLink({
  url,
  action,
  component,
  context,
  actionKey,
  extraPayload,
  className,
  children,
  dataAttributes,
  inertTag = "fragment",
}: SurfaceLinkProps) {
  const { mode, safeUrl, activate } = resolveSurfaceLink(url, action, component, context, extraPayload, actionKey);
  if (mode === "inert" || !safeUrl) {
    if (inertTag === "div") {
      return <div className={className} {...dataAttributes}>{children}</div>;
    }
    if (inertTag === "span") {
      return <span className={className} {...dataAttributes}>{children}</span>;
    }
    return <>{children}</>;
  }

  const disabled = !activate || activate.disabled === true;
  if (surfaceIsStreaming(context.state)) {
    return (
      <span
        className={className}
        {...dataAttributes}
        data-pending-link="true"
        aria-disabled="true"
      >
        {children}
      </span>
    );
  }
  if (mode === "host") {
    return (
      <button
        type="button"
        className={className}
        {...dataAttributes}
        data-action-key={actionKey}
        disabled={disabled}
        aria-disabled={disabled ? true : undefined}
        aria-busy={activate?.pending ? true : undefined}
        onClick={() => {
          if (!disabled) activate?.();
        }}
      >
        {children}
      </button>
    );
  }

  const lower = safeUrl.toLowerCase();
  const isHttp = lower.startsWith("http://") || lower.startsWith("https://");
  return (
    <a
      className={className}
      {...dataAttributes}
      href={safeUrl}
      target={isHttp ? "_blank" : undefined}
      rel={isHttp ? "noopener noreferrer" : undefined}
      referrerPolicy={isHttp ? "no-referrer" : undefined}
      data-action-key={actionKey}
      aria-disabled={disabled ? true : undefined}
      aria-busy={activate?.pending ? true : undefined}
      onClick={(event) => {
        event.preventDefault();
        if (!disabled) activate?.();
      }}
    >
      {children}
    </a>
  );
}

export function SurfaceLink(props: SurfaceLinkProps) {
  return renderSurfaceLink(props);
}
