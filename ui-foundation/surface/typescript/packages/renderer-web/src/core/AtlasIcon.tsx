import { createElement, type HTMLAttributes } from "react";

import { rendererIconNames, type RendererIconName } from "./catalog/icons.generated.ts";
import { lucideIconAliases, lucideIconNodes, type IconNode } from "./iconNodes.generated.ts";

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

/**
 * The root of every Atlas icon asset in `icon-assets.json`. Each asset's geometry is the pinned
 * Lucide icon of the same name, so the icon is drawn from `lucideIconNodes` instead of shipping a
 * second, markup copy of the same geometry; `test/atlas-icon.test.mjs` pins every icon to its asset.
 */
const SVG_ROOT = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": "true",
  focusable: "false",
} as const;

function iconGeometry(name: RendererIconName): IconNode | undefined {
  return lucideIconNodes[lucideIconAliases[name] ?? name];
}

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
  const iconName = isRendererIconName(name) ? name : null;
  const geometry = iconName ? iconGeometry(iconName) : undefined;
  if (!iconName || !geometry) {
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
    : { role: "img", "aria-label": label ?? iconName };
  return (
    <span
      className={`lp-icon-slot ${className ?? ""}`.trim()}
      data-icon={iconName}
      data-size={size}
      data-tone={tone}
      {...semantics}
    >
      {createElement(
        "svg",
        { className: `lp-icon lp-icon-${iconName}`, ...SVG_ROOT },
        geometry.map(([tag, attributes], index) => createElement(tag, { ...attributes, key: index })),
      )}
    </span>
  );
}
