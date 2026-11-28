import { nativePreviewProfile, nativeSurfacePayload, requestNativePreview, type NativePreviewImage, type NativePreviewLayout, type NativePreviewRenderer } from "./nativePreviewApi.ts";
import { withPresetComposePreviews } from "./presetComposePreview.ts";

type Job = {
  key: string;
  renderer: NativePreviewRenderer;
  layout: NativePreviewLayout;
  profileId: string;
  surface: Record<string, unknown>;
  started: boolean;
  users: Set<symbol>;
  promise: Promise<NativePreviewImage>;
  resolve: (image: NativePreviewImage) => void;
  reject: (error: unknown) => void;
};

export function nativePreviewKey(renderer: NativePreviewRenderer, surface: Record<string, unknown>, layout: NativePreviewLayout = "device", profileId?: string): string {
  const profile = nativePreviewProfile(renderer, profileId);
  const prefix = `${renderer}:${layout}:${profile.id}`;
  // Invalid input must reach request validation and its inline error, not crash React render.
  try { return `${prefix}:${JSON.stringify(nativeSurfacePayload(surface))}`; }
  catch { return `${prefix}:invalid:${JSON.stringify(surface)}`; }
}

/**
 * Enough for every Report preset on both platforms plus the Widget presets and regenerated
 * results. Counts PNG bytes only; the browser manages decoded bitmaps itself.
 */
const maxImages = 1000;
const maxBytes = 512 * 1024 * 1024;

/** A shared queue: one render per worker, deduplicated by the full surface payload. */
export class NativePreviewCache {
  private images = new Map<string, NativePreviewImage>();
  private jobs = new Map<string, Job>();
  private active = new Set<NativePreviewRenderer>();
  private bytes = 0;

  private request: typeof requestNativePreview;

  constructor(request = requestNativePreview) { this.request = request; }

  invalidate(renderer: NativePreviewRenderer, surface: Record<string, unknown>, layout: NativePreviewLayout = "device", profileId?: string) {
    const key = nativePreviewKey(renderer, surface, layout, profileId);
    const image = this.images.get(key);
    if (image) this.bytes -= image.blob.size;
    this.images.delete(key);
  }

  load(renderer: NativePreviewRenderer, surface: Record<string, unknown>, signal: AbortSignal, layout: NativePreviewLayout = "device", profileId?: string): Promise<NativePreviewImage> {
    signal.throwIfAborted();
    const profile = nativePreviewProfile(renderer, profileId);
    const key = nativePreviewKey(renderer, surface, layout, profile.id);
    const cached = this.images.get(key);
    if (cached) {
      this.images.delete(key);
      this.images.set(key, cached);
      return Promise.resolve(cached);
    }
    let job = this.jobs.get(key);
    if (!job) {
      let resolve!: Job["resolve"], reject!: Job["reject"];
      const promise = new Promise<NativePreviewImage>((yes, no) => { resolve = yes; reject = no; });
      job = { key, renderer, layout, profileId: profile.id, surface, promise, resolve, reject, started: false, users: new Set() };
      this.jobs.set(key, job);
    }
    const shared = job;
    const user = Symbol();
    shared.users.add(user);
    const result = new Promise<NativePreviewImage>((resolve, reject) => {
      const release = () => {
        signal.removeEventListener("abort", cancel);
        shared.users.delete(user);
        // Drop obsolete queued work. Let an active worker finish so rapid navigation
        // cannot pile up abandoned server-side renders after client cancellation.
        if (!shared.started && !shared.users.size && this.jobs.get(key) === shared) this.jobs.delete(key);
      };
      const cancel = () => { release(); reject(new DOMException("Preview cancelled", "AbortError")); };
      signal.addEventListener("abort", cancel, { once: true });
      shared.promise.then(
        (image) => { release(); if (!signal.aborted) resolve(image); },
        (error: unknown) => { release(); if (!signal.aborted) reject(error); },
      );
    });
    this.pump(renderer);
    return result;
  }

  private pump(renderer: NativePreviewRenderer) {
    if (this.active.has(renderer)) return;
    const job = [...this.jobs.values()].find((item) => item.renderer === renderer && !item.started && item.users.size);
    if (!job) return;
    this.active.add(renderer);
    job.started = true;
    void this.request(renderer, job.surface, AbortSignal.timeout(30_000), undefined, job.layout, job.profileId).then((image) => {
      this.images.set(job.key, image);
      this.bytes += image.blob.size;
      while (this.images.size > maxImages || this.bytes > maxBytes) {
        const [key, oldest] = this.images.entries().next().value!;
        this.images.delete(key);
        this.bytes -= oldest.blob.size;
      }
      job.resolve(image);
    }, (error: unknown) => job.reject(error)).finally(() => {
      this.jobs.delete(job.key);
      this.active.delete(renderer);
      this.pump(renderer);
    });
  }
}

export const nativePreviewCache = new NativePreviewCache(withPresetComposePreviews());
