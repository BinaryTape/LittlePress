import type { AegisArtifact } from "@littlepress/ui-foundation-contracts/aegis";
import { PROGRAM_RUNTIME_LIMITS, parseAegisRuntimeManifest } from "@littlepress/ui-foundation-contracts/aegis-runtime";
import {
  AEGIS_UI_HOST_LIMITS, AEGIS_UI_RUNTIME, parseAegisUiRuntimeManifest,
  type AegisUiImageLimits,
} from "@littlepress/ui-foundation-contracts/aegis-ui-runtime";
import type { MountAegisOptions, PrewarmAegisRuntimeOptions, PrewarmAegisRuntimeResult } from "./types.js";

const MAX_MANIFEST = PROGRAM_RUNTIME_LIMITS.manifest_bytes;
const MAX_ASSETS = PROGRAM_RUNTIME_LIMITS.runtime_bytes;
const ASSET_READ_TIMEOUT_MS = 10_000;
const MAX_PREWARMED_RUNTIMES = 4;
const ROLES = ["bootstrap_html", "bootstrap_script", "display_script", "worker_script"] as const;
const KEYS = ["bootstrap.html", "bootstrap.js", "display.js", "worker.js"] as const;
const MEDIA = ["text/html", "text/javascript", "text/javascript", "text/javascript"] as const;
type RuntimeModule = { asset_key: string; size_bytes: number; sha256: string };
export type RuntimeAssets = {
  bootstrapHtml: string; bootstrapSource: string; displaySource: string; workerSource: string;
  /** Files the fixed display may ask for later; read and verified only when asked. */
  modules: ReadonlyMap<string, RuntimeModule>;
  /** Verified Host-authorized raster image limits from a 2.1.0+ manifest, or null for 2.0.0 / 2d. */
  imageLimits: AegisUiImageLimits | null;
};

export class HostFailure extends Error {
  constructor(readonly code: string) { super(code); }
}

function exactBytes(value: unknown, max: number): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new HostFailure("asset_read_failed");
  if (value.byteLength > max) throw new HostFailure("asset_too_large");
  return new Uint8Array(value);
}

async function sha256(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new HostFailure("crypto_unavailable");
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function decode(bytes: Uint8Array): string {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new HostFailure("asset_encoding"); }
}

async function read(readRuntimeAsset: MountAegisOptions["readRuntimeAsset"], runtime: AegisArtifact["runtime"], key: string,
  signal: AbortSignal, maxBytes: number): Promise<Uint8Array> {
  if (signal.aborted) throw new HostFailure("cancelled");
  try {
    const supplied = await readRuntimeAsset(runtime, key, { signal, maxBytes });
    if (signal.aborted) throw new HostFailure("cancelled");
    return exactBytes(supplied, maxBytes);
  } catch (error) {
    if (error instanceof HostFailure) throw error;
    throw new HostFailure("asset_read_failed");
  }
}

function runtimeCacheKey(runtime: AegisArtifact["runtime"], bridgeVersion: number): string {
  return `${runtime.id}\0${runtime.version}\0${runtime.manifest_sha256}\0${bridgeVersion}`;
}

async function loadRuntimeBytes(
  readRuntimeAsset: MountAegisOptions["readRuntimeAsset"],
  runtime: AegisArtifact["runtime"],
  bridgeVersion: number,
  signal: AbortSignal,
): Promise<RuntimeAssets> {
  const manifestBytes = await read(readRuntimeAsset, runtime, "manifest.json", signal, MAX_MANIFEST);
  if (await sha256(manifestBytes) !== runtime.manifest_sha256) throw new HostFailure("manifest_hash_mismatch");
  if (signal.aborted) throw new HostFailure("cancelled");
  const ui = runtime.id === AEGIS_UI_RUNTIME.id;
  const maxAssets = ui ? AEGIS_UI_HOST_LIMITS.runtime_bytes : MAX_ASSETS;
  let manifest;
  try { manifest = ui ? parseAegisUiRuntimeManifest(decode(manifestBytes)) : parseAegisRuntimeManifest(decode(manifestBytes)); }
  catch { throw new HostFailure("invalid_manifest"); }
  if (manifest.runtime_id !== runtime.id || manifest.runtime_version !== runtime.version
    || manifest.bridge_version !== bridgeVersion) throw new HostFailure("runtime_mismatch");
  let total = 0;
  for (let index = 0; index < ROLES.length; index++) {
    const entry = manifest.assets[ROLES[index]];
    if (entry.asset_key !== KEYS[index] || entry.media_type !== MEDIA[index]
      || entry.size_bytes < 1 || entry.size_bytes > maxAssets) throw new HostFailure("invalid_manifest");
    total += entry.size_bytes;
  }
  if (total > maxAssets) throw new HostFailure("asset_too_large");
  const contents: string[] = [];
  for (let index = 0; index < ROLES.length; index++) {
    const entry = manifest.assets[ROLES[index]];
    const bytes = await read(readRuntimeAsset, runtime, entry.asset_key, signal, Math.min(entry.size_bytes, maxAssets));
    if (bytes.byteLength !== entry.size_bytes) throw new HostFailure("asset_length_mismatch");
    if (await sha256(bytes) !== entry.sha256) throw new HostFailure("asset_hash_mismatch");
    if (signal.aborted) throw new HostFailure("cancelled");
    contents.push(decode(bytes));
  }
  const modules = new Map<string, RuntimeModule>();
  if ("modules" in manifest) for (const entry of manifest.modules) modules.set(entry.asset_key, entry);
  const imageLimits: AegisUiImageLimits | null = "image_limits" in manifest && manifest.image_limits
    ? Object.freeze({ ...manifest.image_limits, media_types: Object.freeze([...manifest.image_limits.media_types]) })
    : null;
  return Object.freeze({ bootstrapHtml: contents[0], bootstrapSource: contents[1], displaySource: contents[2], workerSource: contents[3], modules, imageLimits });
}

/**
 * Runs asset reads under the caller's cancel signal and the read timeout. The Host's reader is
 * raced against both, so one that ignores its signal cannot hold the caller: the result is
 * `cancelled` or `asset_timeout`, never whatever the reader throws when it is aborted.
 */
async function bounded<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const deadline = Date.now() + ASSET_READ_TIMEOUT_MS;
  let rejectStop!: (reason: HostFailure) => void;
  const stopped = new Promise<never>((_resolve, reject) => { rejectStop = reject; });
  // Reject before aborting: the reader's own abort error must not be the one that is reported.
  const stop = (code: string) => {
    rejectStop(new HostFailure(code));
    controller.abort();
  };
  const onAbort = () => stop("cancelled");
  signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => stop("asset_timeout"), ASSET_READ_TIMEOUT_MS);
  if (signal.aborted) onAbort();
  try {
    const result = await Promise.race([work(controller.signal), stopped]);
    if (Date.now() >= deadline) throw new HostFailure("asset_timeout");
    return result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

const prewarmed = new Map<string, RuntimeAssets>();
const prewarmInFlight = new Map<string, { controller: AbortController; promise: Promise<RuntimeAssets> }>();

/**
 * Verifies and holds installed runtime assets in memory keyed by runtime id, version,
 * manifest SHA-256 and bridge version so dual-pin hosts (e.g. 2.0.0 and 2.1.0) keep both
 * bundles isolated without re-reading or re-hashing. Call `releasePrewarmedAegisRuntime()`
 * when leaving the conversation.
 */
export async function prewarmAegisRuntime(options: PrewarmAegisRuntimeOptions): Promise<PrewarmAegisRuntimeResult> {
  const bridgeVersion = options.bridgeVersion ?? 1;
  const key = runtimeCacheKey(options.runtime, bridgeVersion);
  if (prewarmed.has(key)) return { ok: true };
  let active = prewarmInFlight.get(key);
  if (!active) {
    const controller = new AbortController();
    const external = options.signal;
    const onAbort = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener("abort", onAbort, { once: true });
    }
    const promise = bounded(controller.signal, (reading) =>
      loadRuntimeBytes(options.readRuntimeAsset, options.runtime, bridgeVersion, reading))
      .then((assets) => {
        if (prewarmInFlight.get(key)?.promise === promise) {
          prewarmInFlight.delete(key);
          if (prewarmed.size >= MAX_PREWARMED_RUNTIMES) {
            const oldest = prewarmed.keys().next().value;
            if (oldest !== undefined) prewarmed.delete(oldest);
          }
          prewarmed.set(key, assets);
        }
        return assets;
      }, (error) => {
        if (prewarmInFlight.get(key)?.promise === promise) prewarmInFlight.delete(key);
        throw error;
      })
      .finally(() => {
        external?.removeEventListener("abort", onAbort);
      });
    active = { controller, promise };
    prewarmInFlight.set(key, active);
  }
  try {
    await active.promise;
    return { ok: true };
  } catch (error) {
    return { ok: false, code: error instanceof HostFailure ? error.code : "asset_read_failed" };
  }
}

/** Drops any prewarmed Web runtime bundles and cancels in-flight prewarms. */
export function releasePrewarmedAegisRuntime(): void {
  prewarmed.clear();
  for (const active of prewarmInFlight.values()) active.controller.abort();
  prewarmInFlight.clear();
}

/** Reads one on-demand module named in the verified manifest and checks its length and hash. */
export async function readRuntimeModule(options: MountAegisOptions, artifact: AegisArtifact,
  assets: RuntimeAssets, assetKey: string, signal: AbortSignal): Promise<string> {
  const entry = assets.modules.get(assetKey);
  if (!entry) throw new HostFailure("module_unavailable");
  return bounded(signal, async (reading) => {
    const bytes = await read(options.readRuntimeAsset, artifact.runtime, entry.asset_key, reading, entry.size_bytes);
    if (bytes.byteLength !== entry.size_bytes) throw new HostFailure("asset_length_mismatch");
    if (await sha256(bytes) !== entry.sha256) throw new HostFailure("asset_hash_mismatch");
    return decode(bytes);
  });
}

export async function loadRuntime(options: MountAegisOptions, artifact: AegisArtifact,
  signal: AbortSignal): Promise<RuntimeAssets> {
  if (signal.aborted) throw new HostFailure("cancelled");
  const key = runtimeCacheKey(artifact.runtime, artifact.bridge_version);
  const cached = prewarmed.get(key);
  if (cached) return cached;
  const pending = prewarmInFlight.get(key);
  if (pending) {
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        pending.promise,
        new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(new HostFailure("cancelled"));
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } catch {
      if (signal.aborted) {
        throw new HostFailure("cancelled");
      }
      // A failed or cancelled background prewarm falls through to a fresh read with the caller's own reader.
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }
  return bounded(signal, (reading) => loadRuntimeBytes(options.readRuntimeAsset, artifact.runtime, artifact.bridge_version, reading));
}
