import { isRecord } from "./messages.ts";
import type { RenderContext } from "./context.ts";
import { useSurfaceImage } from "./useSurfaceImage.ts";

export type CoreMediaValue = { url?: string; alt?: string; caption?: string; credit?: string };

export function readMediaValue(value: unknown): CoreMediaValue | null {
  if (typeof value === "string") return value.length > 0 ? { url: value } : null;
  if (!isRecord(value)) return null;
  const url = typeof value.url === "string" ? value.url : typeof value.src === "string" ? value.src : undefined;
  const alt = typeof value.alt === "string" ? value.alt : undefined;
  const caption = typeof value.caption === "string" ? value.caption : undefined;
  const credit = typeof value.credit === "string" ? value.credit : undefined;
  return url || alt || caption ? { url, alt, caption, credit } : null;
}

export type CoreMediaProps = {
  media: CoreMediaValue;
  ratio?: "wide" | "feature" | "square" | "portrait";
  className?: string;
  context?: RenderContext;
  streaming?: boolean;
  /** Optional pre-resolved image src shared with a parent (e.g. `ImagePreview`). */
  resolvedSrc?: string | null;
  onImageError?: () => void;
};

const ratios = { wide: "16 / 9", feature: "3 / 2", square: "1 / 1", portrait: "4 / 5" } as const;

export function CoreMedia({ media, ratio = "feature", className, context, streaming, resolvedSrc, onImageError }: CoreMediaProps) {
  const internal = useSurfaceImage(resolvedSrc === undefined ? media.url : undefined, context, { streaming });
  const src = resolvedSrc === undefined ? internal.src : resolvedSrc;
  const handleError = resolvedSrc === undefined ? internal.onError : onImageError;
  if (src) {
    return (
      <div className={`lp-media ${className ?? ""}`.trim()} style={{ aspectRatio: ratios[ratio] }} data-print-part="media" data-print-policy="crop">
        <img src={src} alt={media.alt ?? ""} referrerPolicy="no-referrer" onError={handleError} loading="lazy" />
      </div>
    );
  }
  const label = media.alt ?? media.caption ?? "Media unavailable";
  return (
    <div className={`lp-media lp-media-fallback ${className ?? ""}`.trim()} style={{ aspectRatio: ratios[ratio] }} role="img" aria-label={label}>
      <span className="lp-media-alt lp-caption">{label}</span>
    </div>
  );
}
