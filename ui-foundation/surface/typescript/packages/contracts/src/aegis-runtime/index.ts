import validators from "../generated/aegisRuntimeValidator.cjs";
import { snapshotJson } from "../aegis/validation.js";
import {
  PROGRAM_RUNTIME_LIMITS,
  type AegisRuntimeManifest,
  type AegisEnvelope,
  type AegisFrame,
  type AegisState,
  type AegisInput,
  type AegisActionOutcome,
} from "../generated/aegisRuntimeContract.js";

export { PROGRAM_RUNTIME_LIMITS };
export type {
  AegisRuntimeManifest, AegisEnvelope, AegisFrame, AegisState, AegisInput,
  AegisActionOutcome,
} from "../generated/aegisRuntimeContract.js";

/** Public failure contains only a stable code, owner field path and schema rule. */
export class AegisRuntimeError extends Error {
  constructor(public readonly code: string, public readonly path: string, public readonly rule: string) {
    super(`${code}: ${path || "<root>"}: ${rule}`);
    this.name = "AegisRuntimeError";
  }
}

const allowedPath = new Set([
  "assets", "bootstrap_html", "bootstrap_script", "display_script", "worker_script",
  "asset_key", "media_type", "size_bytes", "sha256", "schema_version", "runtime_id",
  "runtime_version", "bridge_version", "revision", "inputs", "state_revision", "summary",
  "primitives", "targets", "type", "x", "y", "x1", "y1", "x2", "y2", "width",
  "height", "radius", "points", "text", "size", "color", "id", "label", "selected",
  "movable", "target_id", "dx", "dy", "status", "value", "code", "name", "args",
  "expected_revision", "invocation_id", "url", "ok", "error", "instance_id", "session_id",
  "execution_epoch", "request_id", "kind", "payload",
]);

function parse<T>(input: unknown, validator: (value: unknown) => boolean, code: string, maxBytes: number = PROGRAM_RUNTIME_LIMITS.message_bytes): T {
  const snapshot = snapshotJson(input, maxBytes, PROGRAM_RUNTIME_LIMITS.container_depth);
  if ("issue" in snapshot) throw new AegisRuntimeError(code, "", "bounded_json");
  if (snapshot.value === null || typeof snapshot.value !== "object" || Array.isArray(snapshot.value)) {
    throw new AegisRuntimeError(code, "", "object");
  }
  if (!validator(snapshot.value)) {
    const error = (validator as typeof validator & { errors?: ReadonlyArray<{ instancePath: string; keyword: string; params?: { missingProperty?: string } }> }).errors?.[0];
    const parts = (error?.instancePath ?? "").split("/").filter(Boolean);
    if (error?.keyword === "required" && error.params?.missingProperty) parts.push(error.params.missingProperty);
    const path = parts.filter((part) => allowedPath.has(part) || /^\d+$/.test(part)).map((part) => `/${part}`).join("");
    throw new AegisRuntimeError(code, path, error?.keyword ?? "schema");
  }
  return snapshot.value as T;
}

export function parseAegisRuntimeManifest(input: unknown): AegisRuntimeManifest {
  const value = parse<AegisRuntimeManifest>(input, validators.validate_manifest, "invalid_runtime_manifest", PROGRAM_RUNTIME_LIMITS.manifest_bytes);
  const roles = [
    [value.assets.bootstrap_html, "bootstrap.html", "text/html"],
    [value.assets.bootstrap_script, "bootstrap.js", "text/javascript"],
    [value.assets.display_script, "display.js", "text/javascript"],
    [value.assets.worker_script, "worker.js", "text/javascript"],
  ] as const;
  let total = 0;
  for (const [asset, key, media] of roles) {
    if (asset.asset_key !== key || asset.media_type !== media) {
      throw new AegisRuntimeError("invalid_runtime_manifest", "/assets", "asset_role");
    }
    total += asset.size_bytes;
  }
  if (total > PROGRAM_RUNTIME_LIMITS.runtime_bytes) {
    throw new AegisRuntimeError("invalid_runtime_manifest", "/assets", "runtime_bytes");
  }
  return value;
}

export function parseAegisEnvelope(input: unknown): AegisEnvelope {
  return parse(input, validators.validate_envelope, "invalid_envelope");
}

export function parseAegisFrame(input: unknown): AegisFrame {
  const value = parse<AegisFrame>(input, validators.validate_frame, "invalid_frame");
  if (new Set(value.targets.map((target) => target.id)).size !== value.targets.length) {
    throw new AegisRuntimeError("invalid_frame", "/targets", "unique_ids");
  }
  return value;
}

export function parseAegisState(input: unknown): AegisState {
  return parse(input, validators.validate_state, "invalid_state");
}

export function parseAegisInput(input: unknown): AegisInput {
  return parse(input, validators.validate_input, "invalid_input");
}

export function parseAegisActionOutcome(input: unknown): AegisActionOutcome {
  return parse(input, validators.validate_action_outcome, "invalid_action_outcome");
}
