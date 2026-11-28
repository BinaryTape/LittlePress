import { useEffect, useState } from "react";
import { isExecutableUrl, validImageUrl, validResolvedImageSrc } from "../answer/hostValues.ts";
import type { RenderContext } from "./context.ts";

export type SurfaceImageResult = {
  /** Authorized image `src` ready for `<img src>`, or `null` when unavailable/rejected/failed. */
  src: string | null;
  /** Marks the current `src` as failed so the caller falls back to its placeholder. */
  onError: () => void;
};

/**
 * Resolves any image URL through the unified Host image entry point (`images` / `imageLoader`):
 * - When `context.imageLoader` is supplied, every image routes through it — even if `images`
 *   also holds an entry for the same URL. Returning `null` (or throwing) keeps the placeholder
 *   and never falls back to `images` or the raw URL.
 * - When `context.imageLoader` is omitted, `context.images[url]` is preferred when present,
 *   otherwise valid `http://`, `https://`, and `data:image/*` URLs render directly (always with
 *   `referrerPolicy="no-referrer"` at the `<img>` element).
 * - Executable schemes (`javascript:`, `vbscript:`, `data:text/html`) are always rejected.
 */
export function useSurfaceImage(
  rawUrl: string | null | undefined,
  context?: RenderContext,
  options?: { streaming?: boolean },
): SurfaceImageResult {
  const streaming = options?.streaming === true;
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  const preloadedRaw =
    trimmed &&
    !isExecutableUrl(trimmed) &&
    context?.images &&
    Object.prototype.hasOwnProperty.call(context.images, trimmed)
      ? context.images[trimmed]
      : undefined;
  const preloaded = validResolvedImageSrc(preloadedRaw);
  const safeUrl = validImageUrl(trimmed);
  const hostLoader = context?.imageLoader;
  const activeLoader = !streaming && safeUrl ? hostLoader : undefined;

  const [loaded, setLoaded] = useState<{ url: string; loader: typeof hostLoader; src: string } | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!safeUrl || !activeLoader) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => activeLoader(safeUrl))
      .then((resolved) => {
        if (cancelled) return;
        const valid = validResolvedImageSrc(resolved);
        if (valid) {
          setLoaded({ url: safeUrl, loader: activeLoader, src: valid });
        } else {
          setLoaded((prev) => (prev?.url === safeUrl && prev.loader === activeLoader ? null : prev));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoaded((prev) => (prev?.url === safeUrl && prev.loader === activeLoader ? null : prev));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [safeUrl, activeLoader]);

  const candidateSrc = hostLoader
    ? loaded && loaded.url === safeUrl && loaded.loader === hostLoader
      ? loaded.src
      : null
    : (preloaded ?? safeUrl);

  const src = candidateSrc && failedSrc !== candidateSrc ? candidateSrc : null;
  const onError = () => {
    if (candidateSrc) setFailedSrc(candidateSrc);
  };

  return { src, onError };
}
