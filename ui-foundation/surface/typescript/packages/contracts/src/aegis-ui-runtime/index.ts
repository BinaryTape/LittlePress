import validators from "../generated/aegisUiRuntimeValidator.cjs";
import { snapshotJson } from "../aegis/validation.js";
import { AegisRuntimeError, parseAegisState, parseAegisActionOutcome } from "../aegis-runtime/index.js";
import {
  AEGIS_UI_HOST_LIMITS,
  type AegisUiRuntimeManifest,
  type AegisUiEnvelope,
  type AegisUiEnvironment,
} from "../generated/aegisUiRuntimeContract.js";

export { AEGIS_UI_HOST_LIMITS, AegisRuntimeError, parseAegisState, parseAegisActionOutcome };
export type {
  AegisUiRuntimeManifest, AegisUiImageLimits, AegisUiEnvelope, AegisUiEnvironment, AegisUiAppearance,
} from "../generated/aegisUiRuntimeContract.js";
export type { AegisState, AegisActionOutcome } from "../generated/aegisRuntimeContract.js";

/** The runtime this contract describes. A Host allows it by exact id, version and manifest hash. */
export const AEGIS_UI_RUNTIME = Object.freeze({ id: "aegis-quickjs-ui", version: "2.0.0" } as const);
export const AEGIS_UI_IMAGE_RUNTIME = Object.freeze({ id: "aegis-quickjs-ui", version: "2.1.0" } as const);
/** 2.1.0 plus the scene effects of the 3D module. */
export const AEGIS_UI_CINEMATIC_RUNTIME = Object.freeze({ id: "aegis-quickjs-ui", version: "2.2.0" } as const);
/** 2.2.0 plus instanced meshes and procedural reflections. */
export const AEGIS_UI_SCENE_RUNTIME = Object.freeze({ id: "aegis-quickjs-ui", version: "2.3.0" } as const);

const allowedPath = new Set([
  "assets", "modules", "image_limits", "max_bytes", "total_bytes", "max_pixels", "max_side", "max_keys", "max_nodes", "media_types",
  "bootstrap_html", "bootstrap_script", "display_script", "worker_script",
  "asset_key", "media_type", "size_bytes", "sha256", "schema_version", "runtime_id",
  "runtime_version", "bridge_version", "revision", "inputs", "state_revision", "status", "value",
  "code", "name", "args", "data", "width", "height", "expected_revision", "invocation_id", "url",
  "ok", "error", "instance_id", "session_id", "execution_epoch", "request_id", "kind", "payload",
  "theme", "locale", "reducedMotion", "appearance", "color", "text", "boldText", "minTouchTarget",
  "controlHeight", "radius", "space", "bg", "surface", "border", "muted", "accent", "accentText",
  "positive", "danger", "warning", "track", "body", "title", "heading", "caption", "control", "card",
  "pill", "gap", "cardPadding", "cardGap",
]);
const FIXED = [
  ["bootstrap_html", "bootstrap.html", "text/html"],
  ["bootstrap_script", "bootstrap.js", "text/javascript"],
  ["display_script", "display.js", "text/javascript"],
  ["worker_script", "worker.js", "text/javascript"],
] as const;

function parse<T>(input: unknown, validator: (value: unknown) => boolean, code: string, maxBytes: number): T {
  const snapshot = snapshotJson(input, maxBytes, AEGIS_UI_HOST_LIMITS.container_depth);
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

export function parseAegisUiRuntimeManifest(input: unknown): AegisUiRuntimeManifest {
  const value = parse<AegisUiRuntimeManifest>(input, validators.validate_manifest, "invalid_runtime_manifest", AEGIS_UI_HOST_LIMITS.manifest_bytes);
  const keys = new Set<string>(["manifest.json"]);
  let total = 0;
  for (const [role, key, media] of FIXED) {
    const asset = value.assets[role];
    if (asset.asset_key !== key || asset.media_type !== media) {
      throw new AegisRuntimeError("invalid_runtime_manifest", "/assets", "asset_role");
    }
    keys.add(key);
    total += asset.size_bytes;
  }
  for (const module of value.modules) {
    if (module.media_type !== "text/javascript" || !module.asset_key.endsWith(".js") || keys.has(module.asset_key)) {
      throw new AegisRuntimeError("invalid_runtime_manifest", "/modules", "module_key");
    }
    keys.add(module.asset_key);
    total += module.size_bytes;
  }
  if (total > AEGIS_UI_HOST_LIMITS.runtime_bytes) {
    throw new AegisRuntimeError("invalid_runtime_manifest", "/assets", "runtime_bytes");
  }
  if (value.runtime_version === "2.0.0" && value.image_limits !== undefined) {
    throw new AegisRuntimeError("invalid_runtime_manifest", "/image_limits", "image_limits");
  }
  if (value.runtime_version === "2.1.0" || value.runtime_version === "2.2.0" || value.runtime_version === "2.3.0") {
    const limits = value.image_limits;
    if (!limits) {
      throw new AegisRuntimeError("invalid_runtime_manifest", "/image_limits", "image_limits");
    }
    if (
      limits.total_bytes < limits.max_bytes
      || limits.max_pixels > limits.max_side * limits.max_side
      || new Set(limits.media_types).size !== limits.media_types.length
    ) {
      throw new AegisRuntimeError("invalid_runtime_manifest", "/image_limits", "image_limits");
    }
  }
  return value;
}

export function parseAegisUiEnvelope(input: unknown): AegisUiEnvelope {
  const value = parse<AegisUiEnvelope>(input, validators.validate_envelope, "invalid_envelope", AEGIS_UI_HOST_LIMITS.message_bytes);
  if (value.kind === "report" && new TextEncoder().encode(JSON.stringify(value.payload.data ?? null)).length > AEGIS_UI_HOST_LIMITS.report_bytes) {
    throw new AegisRuntimeError("invalid_envelope", "/payload/data", "report_bytes");
  }
  return value;
}

/**
 * The Host's environment for an `aegis-quickjs-ui` program: at launch and in an `environment`
 * message. Checks field formats and ranges only; the runtime itself also checks text contrast.
 */
export function parseAegisUiEnvironment(input: unknown): AegisUiEnvironment {
  return parse<AegisUiEnvironment>(input, validators.validate_environment, "invalid_environment", AEGIS_UI_HOST_LIMITS.message_bytes);
}
