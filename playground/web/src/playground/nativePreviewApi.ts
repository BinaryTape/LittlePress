import type { SurfaceArtifact } from "@littlepress/ui-foundation-contracts/contracts";
import { validateContract } from "@littlepress/ui-foundation-contracts/validation";

import { apiBaseUrl, readApiError } from "./playgroundApi.ts";

export type NativePreviewRenderer = "compose" | "swiftui";
/**
 * `device`: one fixed phone screen (the Widget page). `page`: one image as tall as the
 * content, at a phone's width and 2x, up to 4000 dp / pt (the Report page).
 */
export type NativePreviewLayout = "device" | "page";
/**
 * The screen margin a Host app puts around a full-screen report (16 dp / pt, the Android and
 * iOS default). The renderer draws a surface edge to edge of whatever width it gets, so a
 * page is rendered at the phone width minus both margins and the page adds the margin around it.
 */
export const pageScreenMargin = 16;
export type NativePreviewPosture = "folded" | "unfolded";
export type NativePreviewProfile = {
  id: string;
  requestProfile: string;
  device: string;
  posture?: NativePreviewPosture;
  widthPx: number;
  heightPx: number;
  /**
   * Pixels per dp / pt. The Pixel values are the ones Android Studio's device list gives
   * (xxhdpi for Pixel 10 Pro, 390 dpi for Pixel 11 Pro Fold); the worker draws at the same one.
   */
  density: number;
  /** Whole-screen logical width, rounded to the nearest dp / pt for full-page rendering. */
  screenWidth: number;
};

export const nativePreviewProfiles = {
  compose: [
    { id: "pixel-10-pro", requestProfile: "pixel-10-pro", device: "Pixel 10 Pro", widthPx: 1280, heightPx: 2856, density: 3, screenWidth: 427 },
    { id: "pixel-11-pro-fold-folded", requestProfile: "pixel-11-pro-fold-folded", device: "Pixel 11 Pro Fold", posture: "folded", widthPx: 1080, heightPx: 2342, density: 2.4375, screenWidth: 443 },
    { id: "pixel-11-pro-fold-unfolded", requestProfile: "pixel-11-pro-fold-unfolded", device: "Pixel 11 Pro Fold", posture: "unfolded", widthPx: 2076, heightPx: 2152, density: 2.4375, screenWidth: 852 },
  ],
  swiftui: [
    { id: "iphone-17-pro", requestProfile: "iphone-17-pro", device: "iPhone 17 Pro", widthPx: 1206, heightPx: 2622, density: 3, screenWidth: 402 },
  ],
} as const;
export const nativePreviewLabels = { compose: "Compose", swiftui: "SwiftUI" } as const;

export function nativePreviewProfile(renderer: NativePreviewRenderer, profileId?: string): NativePreviewProfile {
  const profiles: readonly NativePreviewProfile[] = nativePreviewProfiles[renderer];
  const profile = profileId ? profiles.find((item) => item.id === profileId) : profiles[0];
  if (!profile) throw new Error(`Unknown ${renderer} preview profile.`);
  return profile;
}
const pageScale = 2;
const pageMaxHeight = 4000;

export type NativePreviewImage = {
  blob: Blob;
  width: number;
  height: number;
  density: number;
  diagnostics: string[];
  /** A page's measured content height in dp / pt; above 4000 the image is cut there. */
  contentHeight?: number;
};

export function nativeSurfacePayload(surface: Record<string, unknown>): Record<string, unknown> {
  if (validateContract("SurfaceArtifact", surface).length === 0) {
    return surface as SurfaceArtifact;
  }
  throw new Error("A complete, pinned SurfaceArtifact is required for native preview.");
}

/**
 * Why a preview has no picture. `unreachable` covers a stopped service and a blocked
 * cross-origin request: the browser reports both as `TypeError: Failed to fetch`, which says
 * nothing a reader can act on. The panel turns each reason into words.
 */
export class NativePreviewError extends Error {
  // Written out rather than as constructor parameter properties: Node's type stripping, which
  // the unit tests use, rejects parameter properties.
  readonly renderer: NativePreviewRenderer;
  /**
   * `androidSdkMissing`: the launcher skipped Compose preview because no Android SDK was found.
   * `notStarted`: the preview worker failed to build or start in the launcher terminal.
   * `building`: the preview worker is still building in the launcher terminal.
   * `starting`: the preview worker is starting up and not ready yet.
   */
  readonly reason:
    | "unreachable"
    | "blocked"
    | "http"
    | "invalid"
    | "image"
    | "androidSdkMissing"
    | "notStarted"
    | "building"
    | "starting";
  readonly detail: string;
  readonly endpoint: string;

  constructor(
    renderer: NativePreviewRenderer,
    reason: NativePreviewError["reason"],
    detail: string,
    endpoint: string,
  ) {
    super(`${reason} ${endpoint}: ${detail}`);
    this.name = "NativePreviewError";
    this.renderer = renderer;
    this.reason = reason;
    this.detail = detail;
    this.endpoint = endpoint;
  }
}

export const nativePreviewEndpoint = (renderer: NativePreviewRenderer) => `/api/preview/${renderer}/render`;

/**
 * Whether the service answers at all. A `no-cors` request resolves with an opaque response even
 * when the real one was refused, so a resolve here means the page's origin is what was rejected
 * rather than the service being down. Both look like `TypeError: Failed to fetch` otherwise.
 */
async function serviceReachable(fetcher: typeof fetch, signal: AbortSignal): Promise<boolean> {
  const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(3_000)]);
  try {
    await fetcher(`${apiBaseUrl}/health`, { mode: "no-cors", cache: "no-store", signal: probeSignal });
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

/** The reason the service gives for a preview that has not started, when the page has words for it. */
async function previewOffReason(
  response: Response,
): Promise<"androidSdkMissing" | "notStarted" | "building" | "starting" | null> {
  if (response.status !== 503) return null;
  try {
    const payload: unknown = await response.json();
    const type = payload && typeof payload === "object" ? (payload as Record<string, unknown>).error_type : null;
    if (type === "android_sdk_missing") return "androidSdkMissing";
    if (type === "preview_not_started") return "notStarted";
    if (type === "preview_building") return "building";
    if (type === "preview_starting") return "starting";
    return null;
  } catch {
    return null;
  }
}

export async function requestNativePreview(
  renderer: NativePreviewRenderer,
  surface: Record<string, unknown>,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  layout: NativePreviewLayout = "device",
  profileId?: string,
): Promise<NativePreviewImage> {
  const profile = nativePreviewProfile(renderer, profileId);
  const label = nativePreviewLabels[renderer];
  const pageWidth = profile.screenWidth - 2 * pageScreenMargin;
  const endpoint = nativePreviewEndpoint(renderer);
  // Built before the request: a missing pinned artifact is the caller's own problem, and the
  // catch below would otherwise report it as a service that is down.
  const body = JSON.stringify(layout === "page"
    ? { surface: nativeSurfacePayload(surface), [renderer === "compose" ? "width_dp" : "width_pt"]: pageWidth, fit_content: true }
    : { surface: nativeSurfacePayload(surface), device_profile: profile.requestProfile });
  let response: Response;
  try {
    response = await fetcher(`${apiBaseUrl}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "image/png" },
      signal,
      body,
    });
  } catch (error) {
    // A cancel is not a failure to explain: the caller asked for it, and the panel drops it.
    if (signal.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
    // A refused connection and a CORS refusal arrive here with the same unhelpful message; the
    // probe tells them apart so the panel can name the one that applies.
    const blocked = await serviceReachable(fetcher, signal);
    signal.throwIfAborted();
    throw new NativePreviewError(renderer, blocked ? "blocked" : "unreachable", error instanceof Error ? error.message : String(error), endpoint);
  }
  if (!response.ok) {
    const reason = await previewOffReason(response.clone()) ?? "http";
    throw new NativePreviewError(renderer, reason, await readApiError(response), endpoint);
  }
  if (!response.headers.get("content-type")?.startsWith("image/png")) {
    throw new NativePreviewError(renderer, "image", `${label} did not return a PNG image.`, endpoint);
  }
  const width = Number(response.headers.get("X-LittlePress-Preview-Width"));
  const height = Number(response.headers.get("X-LittlePress-Preview-Height"));
  const density = Number(response.headers.get("X-LittlePress-Preview-Density"));
  let contentHeight: number | undefined;
  if (layout === "page") {
    contentHeight = Number(response.headers.get("X-LittlePress-Preview-Content-Height") ?? NaN);
    const pageWidthPx = pageWidth * pageScale;
    // The image is as tall as the content, or cut at the cap; shorter than that means a broken capture.
    const expected = Math.min(contentHeight, pageMaxHeight) * pageScale;
    if (width !== pageWidthPx || density !== pageScale || !Number.isInteger(height) || height < 1 || height > pageMaxHeight * pageScale
      || !Number.isFinite(contentHeight) || contentHeight <= 0 || Math.abs(height - expected) > 2) {
      throw new NativePreviewError(renderer, "image", `${label} returned unexpected image dimensions.`, endpoint);
    }
  } else if (width !== profile.widthPx || height !== profile.heightPx || density !== profile.density
    || width * height > 5_120_000) {
    throw new NativePreviewError(renderer, "image", `${label} returned unexpected image dimensions.`, endpoint);
  }
  const raw: unknown = JSON.parse(response.headers.get("X-LittlePress-Preview-Diagnostics") ?? "[]");
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) {
    throw new NativePreviewError(renderer, "invalid", `${label} returned invalid diagnostics.`, endpoint);
  }
  const blob = await response.blob();
  if (!blob.size || blob.size > 24 * 1024 * 1024) throw new NativePreviewError(renderer, "image", `Invalid ${label} image size.`, endpoint);
  return { blob, width, height, density, diagnostics: raw.slice(0, 20) as string[], ...(contentHeight === undefined ? {} : { contentHeight }) };
}

export async function swiftuiPreviewAvailable(signal: AbortSignal): Promise<boolean> {
  const response = await fetch(`${apiBaseUrl}/api/preview/capabilities`, { signal });
  if (!response.ok) return false;
  const payload: unknown = await response.json();
  return !!payload && typeof payload === "object" && "swiftui" in payload && payload.swiftui === true;
}

/**
 * What the SwiftUI tab shows: the preview (`preview`), the notice for a studio without a Mac
 * preview host (`unavailableHere`), or nothing while that is still unknown (`null`).
 */
export type SwiftuiPreviewAccess = "preview" | "unavailableHere" | null;

export function swiftuiPreviewAccess(hostAvailable: boolean | null): SwiftuiPreviewAccess {
  if (hostAvailable === null) return null;
  return hostAvailable ? "preview" : "unavailableHere";
}
