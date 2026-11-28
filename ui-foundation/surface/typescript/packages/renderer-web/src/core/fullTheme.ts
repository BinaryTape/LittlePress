export const rendererStylePacks = ["neutral", "editorial", "minimal", "system", "m3"] as const;
export type RendererStylePack = (typeof rendererStylePacks)[number];
export type RendererMode = "light" | "dark" | "system";

export function resolveStylePack(value: unknown): RendererStylePack {
  return typeof value === "string" && (rendererStylePacks as readonly string[]).includes(value)
    ? value as RendererStylePack
    : "neutral";
}

export function resolveRendererMode(value: unknown): RendererMode {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}
