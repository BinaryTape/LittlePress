import {
  calculationFunctionCatalog,
  validateContract,
  type SurfaceArtifact,
} from "@littlepress/ui-foundation-contracts";
import {
  isAction,
  isRecord,
  foundationKnownComponents,
  foundationCatalogId,
  foundationCatalogVersion,
  legacyFoundationComponentAliases,
  rendererCatalogId,
  rendererCatalogVersion,
  readA2uiSurfaceState,
  type A2uiSurfaceState,
} from "@littlepress/renderer-web";

// Pure functions this read-only view may evaluate. Calculations only read the delivered
// data and format a value; they never reach the network or the Host.
const calculationCatalog = calculationFunctionCatalog();
const calculationCatalogId = calculationCatalog.catalog.id;
const readOnlyFunctions = new Set([
  "formatDuration",
  ...calculationCatalog.functions.map((definition) => definition.name),
]);
const FORBIDDEN_COMPONENTS = new Set([
  "lp.input-field", "lp.select", "lp.checkbox", "lp.choice-group", "lp.slider", "lp.form", "lp.button",
]);
const ACTION_PROPERTY = /^(?:action|actions)$|Action$|[-_]actions?$/u;
const LIMIT_BYTES = 1024 * 1024;

/** Bound JSON work before the schema validator or runtime traverses untrusted results. */
export function assertWidgetResultSize(value: unknown): void {
  const pending: [unknown, number][] = [[value, 0]];
  let nodes = 0;
  while (pending.length) {
    const [entry, depth] = pending.pop()!;
    if (++nodes > LIMIT_BYTES || depth > 100) throw new Error("The saved card exceeds the JSON resource limits.");
    if (entry && typeof entry === "object") {
      if (!Array.isArray(entry) && ![Object.prototype, null].includes(Object.getPrototypeOf(entry))) {
        throw new Error("The saved card must contain plain JSON.");
      }
      for (const child of Object.values(entry)) pending.push([child, depth + 1]);
    } else if ((typeof entry === "number" && !Number.isFinite(entry))
        || (entry !== null && !["boolean", "number", "string"].includes(typeof entry))) {
      throw new Error("The saved card must contain finite JSON values.");
    }
  }
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > LIMIT_BYTES) {
    throw new Error("The saved card exceeds the 1 MiB result limit.");
  }
}

function enforceReadOnly(component: Record<string, unknown>, artifactCatalogId: string): void {
  const name = String(component.component);
  if (FORBIDDEN_COMPONENTS.has(legacyFoundationComponentAliases[name] ?? name)) {
    throw new Error("The saved card contains an input, form, or action control.");
  }
  for (const [key, value] of Object.entries(component)) {
    if (ACTION_PROPERTY.test(key) && value !== undefined && value !== null) {
      throw new Error("The saved card contains a business action.");
    }
  }
  const pending: unknown[] = [component];
  while (pending.length) {
    const value = pending.pop();
    if (Array.isArray(value)) pending.push(...value);
    else if (isRecord(value)) {
      if (isAction(value) || ("call" in value && !(typeof value.call === "string" && readOnlyFunctions.has(value.call)))) {
        throw new Error("The saved card contains an action or unsupported function.");
      }
      // A calculation may name its own function catalog; every other call must match the
      // component catalog the artifact declares.
      if ("call" in value && "catalogId" in value && value.catalogId !== artifactCatalogId
        && !(typeof value.call === "string" && calculationCatalog.functions.some((definition) => definition.name === value.call)
          && value.catalogId === calculationCatalogId)) {
        throw new Error("The saved card requires an unsupported function catalog.");
      }
      pending.push(...Object.values(value));
    }
  }
}

/** Validate canonical artifacts only. This boundary never parses or compiles authoring. */
export function readWidgetArtifact(artifact: unknown): A2uiSurfaceState {
  assertWidgetResultSize(artifact);
  if (validateContract("SurfaceArtifact", artifact).length) throw new Error("The saved card failed contract validation.");
  const value = artifact as SurfaceArtifact;
  const catalog = value.catalog;
  if (!((catalog.id === foundationCatalogId && catalog.version === foundationCatalogVersion)
      || (catalog.id === rendererCatalogId && catalog.version === rendererCatalogVersion))) {
    throw new Error("The saved card requires an unsupported catalog or version.");
  }
  // Inspect every component declaration, including declarations replaced by later messages.
  for (const message of value.messages) {
    for (const operation of ["createSurface", "updateComponents"]) {
      const body = message[operation];
      if (!isRecord(body) || !Array.isArray(body.components)) continue;
      for (const component of body.components) {
        if (!isRecord(component) || typeof component.id !== "string" || typeof component.component !== "string") {
          throw new Error("The saved card contains a malformed component.");
        }
        if ("catalogId" in component && component.catalogId !== catalog.id) {
          throw new Error("The saved card requires an unsupported component catalog.");
        }
        if (catalog.id === foundationCatalogId && !foundationKnownComponents.has(component.component)) {
          throw new Error("The saved card cannot be displayed by this renderer.");
        }
        enforceReadOnly(component, catalog.id);
      }
    }
    if ("callRendererFunction" in message || "agentFunctionResponse" in message) {
      throw new Error("The saved card contains a function message.");
    }
  }
  const state = readA2uiSurfaceState(value);
  if (!state?.rootComponentId || state.deleted || state.issues.length) {
    throw new Error("The saved card cannot be displayed by this renderer.");
  }
  return state;
}
