import { isRecord } from "./foundation.ts";
import type { RenderContext } from "./context.ts";
import { surfaceIsStreaming } from "../controls/actionDispatch.ts";
import { useSurfaceImage } from "./useSurfaceImage.ts";

export type AtlasMediaValue = { url?: string; alt?: string; caption?: string; credit?: string };

/** v1.0 has no DynamicObject, so cover art arrives as an untyped DynamicValue. */
export function readMediaValue(value: unknown): AtlasMediaValue | null {
  if (typeof value === "string") return value.length > 0 ? { url: value } : null;
  if (!isRecord(value)) return null;
  const url = typeof value.url === "string" ? value.url : typeof value.src === "string" ? value.src : undefined;
  const alt = typeof value.alt === "string" ? value.alt : undefined;
  const caption = typeof value.caption === "string" ? value.caption : undefined;
  const credit = typeof value.credit === "string" ? value.credit : undefined;
  if (!url && !alt && !caption) return null;
  return { url, alt, caption, credit };
}

const placeholderTints = ["ph-a", "ph-b", "ph-c", "ph-d", "ph-e", "ph-f"] as const;

/** Stable tint per asset so a re-render never reshuffles the page's colors. */
function pickTint(seed: string): string {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) % 997;
  }
  return placeholderTints[hash % placeholderTints.length];
}

export type AtlasMediaProps = {
  media: AtlasMediaValue;
  /** Enum ratio steps only — Atlas forbids arbitrary aspect ratios. */
  ratio?: "wide" | "feature" | "square" | "portrait";
  className?: string;
  context?: RenderContext;
};

const ratioValues: Record<NonNullable<AtlasMediaProps["ratio"]>, string> = {
  wide: "16 / 9",
  feature: "3 / 2",
  square: "1 / 1",
  portrait: "4 / 5",
};

/**
 * Media frame with a built-in degraded state: preview sources are frequently
 * placeholder URLs that 404, and a broken-image icon would misrepresent the
 * surface. The Atlas gradient block stands in and keeps the alt text visible.
 */
export function AtlasMedia({ media, ratio = "feature", className, context }: AtlasMediaProps) {
  const streaming = surfaceIsStreaming(context?.state ?? null);
  const { src, onError } = useSurfaceImage(media.url, context, { streaming });
  const seed = media.url ?? media.alt ?? "media";
  const showImage = Boolean(src);

  return (
    <div
      className={`lp-media ${showImage ? "" : pickTint(seed)} ${className ?? ""}`.replace(/\s+/g, " ").trim()}
      style={{ aspectRatio: ratioValues[ratio] }}
      data-print-part="media"
      data-print-policy="crop"
      role="img"
      aria-label={media.alt ?? "Media"}
    >
      {showImage && src ? (
        <img src={src} alt={media.alt ?? ""} referrerPolicy="no-referrer" onError={onError} loading="lazy" />
      ) : (
        <span className="lp-media-alt lp-caption">{media.alt ?? "Media placeholder"}</span>
      )}
    </div>
  );
}
