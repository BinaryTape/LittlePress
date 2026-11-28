import type { HTMLAttributes } from "react";

import {
  rendererIconMarkup,
  rendererIconNames,
  type RendererIconName,
} from "./catalog/icons.generated.ts";

export type { RendererIconName } from "./catalog/icons.generated.ts";

export type AtlasIconSize = "sm" | "md" | "lg";
export type AtlasIconTone =
  | "default"
  | "muted"
  | "accent"
  | "info"
  | "positive"
  | "warning"
  | "danger";

const iconNames: ReadonlySet<string> = new Set(rendererIconNames);

export function isRendererIconName(value: unknown): value is RendererIconName {
  return typeof value === "string" && iconNames.has(value);
}

export type AtlasIconProps = {
  name: unknown;
  size?: AtlasIconSize;
  tone?: AtlasIconTone;
  label?: string;
  decorative?: boolean;
  className?: string;
};

/**
 * Renders only markup generated from the vendored Atlas icon allowlist.
 * Surface data can select a name, but can never inject SVG or path data.
 */
export function AtlasIcon({
  name,
  size = "md",
  tone = "default",
  label,
  decorative = !label,
  className,
}: AtlasIconProps) {
  if (!isRendererIconName(name)) {
    if (decorative) return null;
    const fallbackLabel = label?.trim() || "Icon unavailable";
    return (
      <span
        className={`lp-icon-slot lp-icon-fallback ${className ?? ""}`.trim()}
        data-icon-fallback="true"
        role="img"
        aria-label={fallbackLabel}
      >
        {fallbackLabel}
      </span>
    );
  }
  const semantics: HTMLAttributes<HTMLSpanElement> = decorative
    ? { "aria-hidden": true }
    : { role: "img", "aria-label": label ?? name };
  return (
    <span
      className={`lp-icon-slot ${className ?? ""}`.trim()}
      data-icon={name}
      data-size={size}
      data-tone={tone}
      {...semantics}
      dangerouslySetInnerHTML={{ __html: rendererIconMarkup[name] }}
    />
  );
}
