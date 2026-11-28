/**
 * The A2UI message state machine.
 *
 * Pure functions, zero DOM: a flat component table plus one data model, folded
 * over `createSurface` / `updateComponents` / `updateDataModel` / `deleteSurface`.
 * This is the piece the Compose and SwiftUI decoders have to agree with, so it
 * is kept free of React and testable with `node --test`.
 */
import {
  readCreateSurface,
  readAgentFunctionResponse,
  readCallRendererFunction,
  readDeleteSurface,
  readMessageKind,
  readUpdateComponents,
  readUpdateDataModel,
  type A2uiComponent,
  type A2uiFunctionResponse,
  type A2uiJsonObject,
  type A2uiMessage,
} from "./messages.ts";
import { deletePointer, parsePointer, writePointer } from "./pointer.ts";
import { foundationCatalogId, foundationKnownComponents } from "./catalog.ts";
import { layoutContainerComponents } from "../page/layoutGeometry.ts";

const defaultKnownComponents: ReadonlySet<string> = new Set([
  ...foundationKnownComponents,
  ...layoutContainerComponents,
]);

export type A2uiIssueKind =
  | "unknown_message"
  | "surface_mismatch"
  | "no_surface"
  | "invalid_pointer"
  | "unsupported_component"
  | "deleted_surface"
  | "duplicate_surface"
  | "function_not_allowed";

export type A2uiIssue = {
  kind: A2uiIssueKind;
  /** Index of the offending message within the applied batch. */
  messageIndex: number;
  detail: string;
};

export type A2uiSurfaceState = {
  /** Original artifact identity and revision, set by the bundle reader, never sent on the wire. */
  sourceRevision?: string;
  surfaceId: string | null;
  catalogId: string | null;
  rendererHints: A2uiJsonObject;
  releaseManifest: A2uiJsonObject | null;
  /** Flat id -> component table, exactly as A2UI models a surface. */
  components: Readonly<Record<string, A2uiComponent>>;
  /** Declaration order, kept for debug listings and stable placeholder output. */
  componentIds: readonly string[];
  rootComponentId: string | null;
  dataModel: unknown;
  /** `deleteSurface` leaves the state addressable but empty. */
  deleted: boolean;
  appliedMessageCount: number;
  agentFunctionResponses: readonly A2uiFunctionResponse[];
  issues: readonly A2uiIssue[];
};

export type ApplyMessagesOptions = {
  /**
   * Component names this renderer can draw. Anything else is recorded as an
   * `unsupported_component` issue and rendered by the placeholder card.
   * Defaults to the public Foundation catalog plus generic layout containers.
   */
  knownComponents?: ReadonlySet<string>;
};

export function createEmptyA2uiState(): A2uiSurfaceState {
  return {
    surfaceId: null,
    catalogId: null,
    rendererHints: {},
    releaseManifest: null,
    components: {},
    componentIds: [],
    rootComponentId: null,
    dataModel: {},
    deleted: false,
    appliedMessageCount: 0,
    agentFunctionResponses: [],
    issues: [],
  };
}

/** `root` when present, otherwise the first declared component. */
function pickRootComponentId(components: A2uiComponent[]): string | null {
  if (components.length === 0) return null;
  const explicitRoot = components.find((component) => component.id === "root");
  return (explicitRoot ?? components[0]).id;
}

function indexComponents(components: A2uiComponent[]): {
  table: Record<string, A2uiComponent>;
  ids: string[];
} {
  const table: Record<string, A2uiComponent> = {};
  const ids: string[] = [];
  for (const component of components) {
    if (!(component.id in table)) ids.push(component.id);
    table[component.id] = component;
  }
  return { table, ids };
}

function collectUnsupported(
  components: A2uiComponent[],
  known: ReadonlySet<string>,
  messageIndex: number,
): A2uiIssue[] {
  const seen = new Set<string>();
  const issues: A2uiIssue[] = [];
  for (const component of components) {
    if (known.has(component.component) || seen.has(component.component)) continue;
    seen.add(component.component);
    issues.push({
      kind: "unsupported_component",
      messageIndex,
      detail: `${component.component} (id "${component.id}") has no renderer implementation yet; drawing the placeholder card.`,
    });
  }
  return issues;
}

/**
 * Folds a message batch onto a state. Always returns a new object; the input is
 * never mutated, so re-applying the whole history is a legitimate way to
 * recompute (the playground does exactly that on every render).
 */
export function applyMessages(
  state: A2uiSurfaceState,
  messages: readonly A2uiMessage[],
  options: ApplyMessagesOptions = {},
): A2uiSurfaceState {
  const known = options.knownComponents ?? defaultKnownComponents;
  // A direct caller supplies a new revision. The bundle reader restores provenance
  // after applying its explicitly separated live input messages.
  let next: A2uiSurfaceState = state.sourceRevision === undefined || messages.length === 0
    ? state : { ...state, sourceRevision: undefined };
  const issues: A2uiIssue[] = [...state.issues];
  let applied = state.appliedMessageCount;

  function reject(kind: A2uiIssueKind, messageIndex: number, detail: string) {
    issues.push({ kind, messageIndex, detail });
  }

  messages.forEach((message, messageIndex) => {
    const kind = readMessageKind(message);

    if (kind === null) {
      reject("unknown_message", messageIndex, "Message carries no recognized A2UI v1.0 envelope member.");
      return;
    }

    if (kind === "createSurface") {
      const payload = readCreateSurface(message);
      if (!payload) {
        reject("unknown_message", messageIndex, "createSurface is missing surfaceId.");
        return;
      }
      if (next.surfaceId !== null) {
        reject("duplicate_surface", messageIndex, `Surface id "${payload.surfaceId}" cannot be created twice in one renderer lifetime.`);
        return;
      }
      const components = payload.components ?? [];
      const { table, ids } = indexComponents(components);
      issues.push(...collectUnsupported(components, known, messageIndex));
      const extensions = payload.metadata?.extensions;
      const littlepress = extensions && typeof extensions.littlepress === "object" && extensions.littlepress !== null
        ? (extensions.littlepress as A2uiJsonObject)
        : {};
      next = {
        surfaceId: payload.surfaceId,
        catalogId: payload.catalogId ?? foundationCatalogId,
        rendererHints: littlepress,
        releaseManifest: state.releaseManifest,
        components: table,
        componentIds: ids,
        rootComponentId: pickRootComponentId(components),
        dataModel: payload.dataModel ?? {},
        deleted: false,
        appliedMessageCount: 0,
        agentFunctionResponses: state.agentFunctionResponses,
        issues: [],
      };
      applied += 1;
      return;
    }

    if (kind === "callRendererFunction") {
      const payload = readCallRendererFunction(message);
      if (!payload) {
        reject("unknown_message", messageIndex, "callRendererFunction is malformed.");
        return;
      }
      reject(
        "function_not_allowed",
        messageIndex,
        `Function "${payload.callFunction.call}" is renderer-only in the LittlePress catalog and cannot be called by the agent.`,
      );
      return;
    }

    if (kind === "agentFunctionResponse") {
      const payload = readAgentFunctionResponse(message);
      if (!payload) {
        reject("unknown_message", messageIndex, "agentFunctionResponse is malformed.");
        return;
      }
      next = { ...next, agentFunctionResponses: [...next.agentFunctionResponses, payload] };
      applied += 1;
      return;
    }

    // Every other member targets an existing surface.
    const targetSurfaceId =
      kind === "updateComponents"
        ? readUpdateComponents(message)?.surfaceId
        : kind === "updateDataModel"
          ? readUpdateDataModel(message)?.surfaceId
          : readDeleteSurface(message)?.surfaceId;

    if (!targetSurfaceId) {
      reject("unknown_message", messageIndex, `${kind} is missing a usable surfaceId.`);
      return;
    }
    if (next.surfaceId === null) {
      reject("no_surface", messageIndex, `${kind} arrived before any createSurface.`);
      return;
    }
    if (next.surfaceId !== targetSurfaceId) {
      reject(
        "surface_mismatch",
        messageIndex,
        `${kind} targets surface "${targetSurfaceId}" but the runtime holds "${next.surfaceId}".`,
      );
      return;
    }
    if (next.deleted) {
      reject("deleted_surface", messageIndex, `${kind} arrived after the surface was deleted.`);
      return;
    }

    if (kind === "updateComponents") {
      const payload = readUpdateComponents(message);
      if (!payload) return;
      const table = { ...next.components };
      const ids = [...next.componentIds];
      for (const component of payload.components) {
        if (!(component.id in table)) ids.push(component.id);
        table[component.id] = component;
      }
      issues.push(...collectUnsupported(payload.components, known, messageIndex));
      const merged = ids.map((id) => table[id]).filter((component): component is A2uiComponent => Boolean(component));
      next = { ...next, components: table, componentIds: ids, rootComponentId: pickRootComponentId(merged) };
      applied += 1;
      return;
    }

    if (kind === "updateDataModel") {
      const payload = readUpdateDataModel(message);
      if (!payload) return;
      const path = payload.path ?? "";
      if (parsePointer(path) === null) {
        reject("invalid_pointer", messageIndex, `updateDataModel path "${path}" is not a JSON Pointer.`);
        return;
      }
      // Current v1: literal null means deletion; `value` itself is required.
      const dataModel = payload.value === null
        ? (deletePointer(next.dataModel, path) ?? {})
        : writePointer(next.dataModel, path, payload.value);
      next = { ...next, dataModel };
      applied += 1;
      return;
    }

    next = {
      ...next,
      components: {},
      componentIds: [],
      rootComponentId: null,
      dataModel: {},
      deleted: true,
    };
    applied += 1;
  });

  return { ...next, appliedMessageCount: applied, issues };
}

export function hasRenderableSurface(state: A2uiSurfaceState | null): boolean {
  return Boolean(state && !state.deleted && state.rootComponentId);
}

/** Distinct component names in the surface that no renderer implementation covers. */
export function listUnsupportedComponents(
  state: A2uiSurfaceState,
  knownComponents: ReadonlySet<string> = defaultKnownComponents,
): string[] {
  const unsupported = new Set<string>();
  for (const id of state.componentIds) {
    const component = state.components[id];
    if (component && !knownComponents.has(component.component)) unsupported.add(component.component);
  }
  return [...unsupported].sort();
}

export type A2uiSurfaceSummary = {
  surfaceId: string;
  surfaceType: string;
  stylePack: string;
  mode: string;
  pageFormat: string;
  publishState: string;
  catalogId: string;
  componentCount: number;
  unsupportedCount: number;
  issueCount: number;
};

function readRendererHint(state: A2uiSurfaceState, key: string, fallback: string): string {
  const value = state.rendererHints[key];
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function readPublishState(state: A2uiSurfaceState): string {
  const publication = state.releaseManifest?.publication;
  if (typeof publication !== "object" || publication === null || Array.isArray(publication)) return "unknown";
  const value = (publication as A2uiJsonObject).state;
  return typeof value === "string" && value.length > 0 ? value : "unknown";
}

export function summarizeA2uiState(
  state: A2uiSurfaceState | null,
  knownComponents: ReadonlySet<string> = defaultKnownComponents,
): A2uiSurfaceSummary | null {
  if (!state || !state.surfaceId) return null;
  return {
    surfaceId: state.surfaceId,
    surfaceType: readRendererHint(state, "surfaceType", "unknown"),
    stylePack: readRendererHint(state, "stylePack", "neutral"),
    mode: readRendererHint(state, "mode", "system"),
    pageFormat: readRendererHint(state, "flowModel", "linear_feed"),
    publishState: readPublishState(state),
    catalogId: state.catalogId ?? "unknown",
    componentCount: state.componentIds.length,
    unsupportedCount: listUnsupportedComponents(state, knownComponents).length,
    issueCount: state.issues.length,
  };
}

/**
 * Builds the `updateDataModel` message for the catalog's `toggleLocalFlag`
 * client function. A2UI v1.0 has no primitive for client-local state changes
 * (ADR 0004 gap 3), so the renderer synthesizes one and feeds it back through
 * the same state machine instead of keeping a shadow store.
 */
export function buildLocalToggleMessage(state: A2uiSurfaceState, path: string): A2uiMessage | null {
  if (!state.surfaceId || parsePointer(path) === null) return null;
  const current = readPointerValue(state.dataModel, path);
  return {
    version: "v1.0",
    updateDataModel: { surfaceId: state.surfaceId, path, value: !current },
  };
}

function readPointerValue(dataModel: unknown, path: string): boolean {
  const segments = parsePointer(path);
  if (segments === null) return false;
  let cursor: unknown = dataModel;
  for (const segment of segments) {
    if (typeof cursor !== "object" || cursor === null) return false;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor === true;
}
