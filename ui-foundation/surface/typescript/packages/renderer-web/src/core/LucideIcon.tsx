import { createElement } from "react";
import { lucideIconAliases, lucideIconNodes, type IconNode } from "./iconNodes.generated.ts";
import { lucideIconNames, isLucideIconName, type LucideIconName } from "./lucideIcons.ts";

export type LucideIconSize = "sm" | "md" | "lg";
export type LucideIconTone = "default" | "muted" | "accent" | "info" | "positive" | "warning" | "danger";

/**
 * Root attributes, matching the pinned lucide-react `defaultAttributes`, so the
 * data-driven path renders exactly what the upstream component rendered.
 */
const SVG_ROOT = {
  xmlns: "http://www.w3.org/2000/svg",
  width: 24,
  height: 24,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** Resolve a published name, following upstream's re-export aliases. */
function iconGeometry(name: unknown): IconNode | null {
  if (typeof name !== "string") return null;
  const canonical = lucideIconAliases[name] ?? name;
  return lucideIconNodes[canonical] ?? null;
}

export type LucideIconProps = {
  name: unknown;
  size?: LucideIconSize;
  tone?: LucideIconTone;
  label?: string;
  decorative?: boolean;
  className?: string;
};

/**
 * Geometry comes from the pinned Lucide package at build time and is drawn with
 * `createElement`, never `dangerouslySetInnerHTML`: remote content supplies an
 * icon *name*, never markup. The bundled set is the whole pinned catalog, so a
 * renderer never silently drops an icon the compiler accepted.
 */
export function LucideIcon({
  name,
  size = "md",
  tone = "default",
  label,
  decorative = !label,
  className,
}: LucideIconProps) {
  const geometry = iconGeometry(name);
  if (!geometry) {
    if (decorative) return null;
    return (
      <span className={`lp-icon-slot lp-icon-fallback ${className ?? ""}`.trim()} role="img" aria-label={label ?? "Icon unavailable"} data-icon-fallback="true">
        {label ?? "Icon unavailable"}
      </span>
    );
  }
  return (
    <span
      className={`lp-icon-slot ${className ?? ""}`.trim()}
      data-icon={name as string}
      data-size={size}
      data-tone={tone}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : (label ?? (name as string))}
      aria-hidden={decorative ? true : undefined}
    >
      {createElement(
        "svg",
        { ...SVG_ROOT, "aria-hidden": "true", focusable: "false" },
        geometry.map(([tag, attributes], index) => createElement(tag, { ...attributes, key: index })),
      )}
    </span>
  );
}

export { lucideIconNames, isLucideIconName, type LucideIconName };
