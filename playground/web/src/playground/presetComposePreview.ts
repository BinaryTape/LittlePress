import {
  nativePreviewProfile, nativeSurfacePayload, requestNativePreview,
  type NativePreviewImage,
} from "./nativePreviewApi.ts";
import { withPlaygroundSampleImages } from "./flow/widget/sampleImages.ts";

/**
 * The surface a saved preset is previewed with, exactly as the page asks for it: the catalog loader
 * points sample photo addresses at the Playground's own copy. The build script renders and keys the
 * preset images with this, so the page finds them; keyed on the published addresses, the photo
 * presets never matched and were rendered live on every visit.
 */
export function presetPreviewSurface(entry: { artifact?: unknown }): Record<string, unknown> {
  return withPlaygroundSampleImages(nativeSurfacePayload(entry.artifact as Record<string, unknown>));
}

/** Key order must not change the identity of the same complete public artifact. */
export async function previewSurfaceHash(surface: Record<string, unknown>): Promise<string> {
  const json = JSON.stringify(nativeSurfacePayload(surface), (_key, value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
    }
    return value;
  });
  return previewBytesHash(new TextEncoder().encode(json));
}

export async function previewBytesHash(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((part) => part.toString(16).padStart(2, "0")).join("");
}

type PresetImage = {
  sha256: string; width: number; height: number; density: number; diagnostics: string[];
};
type Manifest = { version: 1; images: Record<string, PresetImage> };
const hexHash = /^[a-f0-9]{64}$/;
const root = "/presets/compose/";

/** Reuse only release-built public presets; every other result keeps the live request path. */
export function withPresetComposePreviews(live = requestNativePreview): typeof requestNativePreview {
  let manifest: Promise<Manifest | null> | undefined;
  return async (renderer, surface, signal, fetcher = fetch, layout = "device", profileId) => {
    if (renderer === "compose" && layout === "device") {
      try {
        const profile = nativePreviewProfile(renderer, profileId);
        const key = `${await previewSurfaceHash(surface)}:${profile.id}`;
        manifest ??= fetcher(`${root}manifest.json`, { cache: "no-cache", signal: AbortSignal.timeout(5000) })
          .then(async (response) => response.ok ? await response.json() as Manifest : null)
          .catch(() => null);
        const listing = await manifest;
        signal.throwIfAborted();
        const entry = listing?.version === 1 ? listing.images?.[key] : null;
        if (entry && hexHash.test(entry.sha256) && entry.width === profile.widthPx && entry.height === profile.heightPx
          && entry.density === profile.density && Array.isArray(entry.diagnostics)
          && entry.diagnostics.length <= 20 && entry.diagnostics.every((item) => typeof item === "string")) {
          const response = await fetcher(`${root}${entry.sha256}.png`, { signal });
          if (response.ok && response.headers.get("content-type")?.startsWith("image/png")) {
            const blob = await response.blob();
            if (blob.size <= 24 * 1024 * 1024) {
              const bytes = new Uint8Array(await blob.arrayBuffer());
              const view = new DataView(bytes.buffer);
              if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a
                && view.getUint32(12) === 0x49484452 && view.getUint32(16) === entry.width
                && view.getUint32(20) === entry.height && await previewBytesHash(bytes) === entry.sha256) {
                signal.throwIfAborted();
                return { blob, width: entry.width, height: entry.height, density: entry.density, diagnostics: entry.diagnostics } satisfies NativePreviewImage;
              }
            }
          }
        }
      } catch {
        // Missing build output, stale manifests or damaged files cannot disable live rendering.
        signal.throwIfAborted();
      }
    }
    return live(renderer, surface, signal, fetcher, layout, profileId);
  };
}
