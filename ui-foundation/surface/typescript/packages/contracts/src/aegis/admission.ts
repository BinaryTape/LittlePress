import type { AegisArtifact } from "../generated/aegisContract.js";
import { artifactIssues, isAegisArtifact, limits, snapshotJson, type AegisIssue } from "./validation.js";

interface AegisPolicy {
  enabled: boolean;
  runtimes: ReadonlyArray<AegisArtifact["runtime"]>;
  surfaceActions: readonly string[];
  registeredActions: readonly string[];
  clientEffects: readonly string[];
  maxSourceBytes?: number;
  sourceTimeoutMs?: number;
  fallbackText: string;
}

interface PrepareOptions {
  artifact: unknown;
  policy: AegisPolicy;
  readSource: (assetKey: string, options: { signal: AbortSignal; maxBytes: number }) => Promise<Uint8Array>;
  signal?: AbortSignal;
}

type FailureCode = "invalid_policy" | "invalid_artifact" | "source_too_large" | "source_read_failed"
  | "source_length_mismatch" | "source_hash_mismatch" | "source_encoding" | "crypto_unavailable"
  | "source_timeout" | "cancelled";
type FallbackReason = "disabled" | "unsupported_schema" | "unsupported_bridge" | "runtime_not_allowed"
  | "missing_action" | "missing_client_effect";
type PreparationResult =
  | { status: "ready"; artifact: AegisArtifact; sourceText: string }
  | { status: "fallback"; reason: FallbackReason; fallbackText: string }
  | { status: "failed"; error: { code: FailureCode; issues?: AegisIssue[] }; fallbackText: string };

/** Validate admission and source bytes. Never execute source or create a container. */
export async function prepareAegisArtifact(options: PrepareOptions): Promise<PreparationResult> {
  const { policy, readSource, signal } = options;
  let fallbackText = typeof policy?.fallbackText === "string" ? policy.fallbackText : "Program unavailable.";
  const fail = (code: FailureCode, issues?: AegisIssue[]): PreparationResult => ({
    status: "failed", error: { code, ...(issues ? { issues } : {}) }, fallbackText,
  });
  const fallback = (reason: FallbackReason): PreparationResult => ({ status: "fallback", reason, fallbackText });
  if (!policy || typeof policy.enabled !== "boolean" || typeof policy.fallbackText !== "string"
    || !fallbackText.trim() || fallbackText.length > 4096) {
    fallbackText = "Program unavailable.";
    return fail("invalid_policy");
  }
  if (!policy.enabled) return fallback("disabled");
  const maxBytes = policy.maxSourceBytes ?? limits.source_bytes;
  const timeoutMs = policy.sourceTimeoutMs ?? limits.source_timeout_ms;
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > limits.source_bytes
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > limits.source_timeout_ms
    || !Array.isArray(policy.runtimes) || !Array.isArray(policy.surfaceActions)
    || !Array.isArray(policy.registeredActions) || !Array.isArray(policy.clientEffects)
    || typeof readSource !== "function") return fail("invalid_policy");
  if (signal?.aborted) return fail("cancelled");
  const snapshot = snapshotJson(options.artifact);
  if ("issue" in snapshot) return fail("invalid_artifact", [snapshot.issue]);
  const value = snapshot.value;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    if ("schema_version" in value && typeof value.schema_version === "string" && value.schema_version !== "1.0") {
      return fallback("unsupported_schema");
    }
    if ("bridge_version" in value && typeof value.bridge_version === "number"
      && Number.isInteger(value.bridge_version) && value.bridge_version !== 1) return fallback("unsupported_bridge");
  }
  if (!isAegisArtifact(value)) return fail("invalid_artifact", artifactIssues(value));
  const artifact = value;
  fallbackText = artifact.fallback.text;
  if (!policy.runtimes.some((runtime) => runtime?.id === artifact.runtime.id
    && runtime.version === artifact.runtime.version && runtime.manifest_sha256 === artifact.runtime.manifest_sha256)) {
    return fallback("runtime_not_allowed");
  }
  if (artifact.required_actions.some((name) => !policy.surfaceActions.includes(name) || !policy.registeredActions.includes(name))) {
    return fallback("missing_action");
  }
  if (artifact.client_effects.some((name) => !policy.clientEffects.includes(name))) return fallback("missing_client_effect");
  if (artifact.source.size_bytes > maxBytes) return fail("source_too_large");
  if (!globalThis.crypto?.subtle) return fail("crypto_unavailable");

  const controller = new AbortController();
  let settle: (result: PreparationResult) => void;
  let finished = false;
  const stopped = new Promise<PreparationResult>((resolve) => { settle = resolve; });
  const stop = (code: "cancelled" | "source_timeout") => {
    if (finished) return;
    finished = true;
    // Settle before abort listeners can synchronously resolve or reject a Host read.
    settle(fail(code));
    controller.abort();
  };
  const onAbort = () => stop("cancelled");
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => stop("source_timeout"), timeoutMs);
  if (signal?.aborted) onAbort();

  const load = async (): Promise<PreparationResult> => {
    if (finished) return fail("cancelled");
    let bytes: Uint8Array;
    try {
      const supplied = await readSource(artifact.source.asset_key, { signal: controller.signal, maxBytes });
      if (finished) return fail("cancelled");
      if (!(supplied instanceof Uint8Array)) return fail("source_read_failed");
      if (supplied.byteLength > maxBytes) return fail("source_too_large");
      if (supplied.byteLength !== artifact.source.size_bytes) return fail("source_length_mismatch");
      // Retain the exact verified bytes even if the Host reuses its buffer while digest awaits.
      bytes = new Uint8Array(supplied);
    } catch {
      return fail("source_read_failed");
    }
    let sourceText: string;
    try {
      sourceText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return fail("source_encoding");
    }
    let digest: ArrayBuffer;
    try {
      digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    } catch {
      return fail("crypto_unavailable");
    }
    if (finished || controller.signal.aborted) return fail("cancelled");
    const actualHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (actualHash !== artifact.source.sha256) return fail("source_hash_mismatch");
    return { status: "ready", artifact, sourceText };
  };
  try {
    return await Promise.race([stopped, load()]);
  } finally {
    finished = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
