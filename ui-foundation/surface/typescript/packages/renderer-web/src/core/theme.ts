export const rendererStylePacks = ["neutral"] as const;
export type RendererStylePack = (typeof rendererStylePacks)[number];
export type RendererMode = "light" | "dark" | "system";

export function resolveStylePack(value: unknown, knownPacks: readonly string[] = rendererStylePacks): string {
  return typeof value === "string" && knownPacks.includes(value) ? value : "neutral";
}

export function resolveRendererMode(value: unknown): RendererMode {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}
