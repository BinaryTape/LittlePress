/**
 * One surface a Host keeps current with a snapshot and then only updates.
 *
 * A whole answer is streamed this way: the first compile result is the `snapshot` (a
 * `SurfaceArtifact`), and each later one arrives as a `SurfaceUpdate`, the messages that
 * changed from `base_revision` to `revision`. The same rules as `LittlePressSurfaceStream` in
 * Compose and SwiftUI: neither call changes what is shown unless it returns `applied`; on
 * `needs_snapshot` the Host sends a whole snapshot (also after a reconnect or a reload);
 * `ignored` needs nothing. Once the answer is done, only its Widget can still change.
 *
 * Every message, in a snapshot or an update, gets the same checks as on the native SDKs and
 * is folded onto the state already shown; earlier messages are not replayed.
 */
import { readLocalA2uiArtifact } from "../core/bundle.ts";
import { isChildTemplate, isRecord, readMessageKind, type A2uiMessage } from "../core/messages.ts";
import { parsePointer } from "../core/pointer.ts";
import {
  applyMessages,
  createEmptyA2uiState,
  type A2uiIssue,
  type A2uiSurfaceState,
  type ApplyMessagesOptions,
} from "../core/state.ts";

export type SnapshotReason =
  /** No snapshot has been shown yet. */
  | "no_snapshot"
  /** The update is for another surface than the one shown. */
  | "surface_mismatch"
  /** The update starts from another revision than the one shown: one went missing. */
  | "base_mismatch"
  /** What arrived failed validation, or changes more than the Widget of an answer already done. */
  | "invalid_update";

/** What a snapshot or an update did to the surface a stream shows. */
export type SurfaceStreamResult =
  /** Validated and committed; the surface draws `revision` on the next render. */
  | { status: "applied"; revision: number }
  /** Not newer than the `revision` shown (a late or repeated one); nothing changed. */
  | { status: "ignored"; revision: number }
  /** Nothing changed; the Host should send a whole snapshot. */
  | { status: "needs_snapshot"; reason: SnapshotReason };

export type SurfaceStream = {
  /**
   * Shows a whole `SurfaceArtifact` (an object, or its JSON text). One of another surface
   * replaces what is shown; one of the same surface replaces it in place when its `revision`
   * is newer. Once the answer is done, a snapshot of it is taken only if it changes nothing
   * but the Widget, and is refused with `invalid_update` otherwise (do not send it again); to
   * show the whole answer anew, use a new stream.
   */
  snapshot(artifact: unknown): SurfaceStreamResult;
  /**
   * Applies a `SurfaceUpdate` (an object, or its JSON text) to the surface shown. It must be
   * for that surface and start from the revision shown. Once the answer is done, an update may
   * change only its Widget (as a Widget refresh does).
   */
  update(update: unknown): SurfaceStreamResult;
  /** The surface drawn now, or null before the first snapshot. */
  getState(): A2uiSurfaceState | null;
  /** The revision drawn now, or null before the first snapshot. */
  getRevision(): number | null;
  /** Called after each `applied`; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
};

const MAX_DEPTH = 48;
const MAX_POINTER_LENGTH = 1024;
const MAX_POINTER_SEGMENTS = 32;
const MAX_COMPONENT_ID_LENGTH = 160;

function parse(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function readRevision(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function withinDepth(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return false;
  if (Array.isArray(value)) return value.every((entry) => withinDepth(entry, depth + 1));
  if (isRecord(value)) return Object.values(value).every((entry) => withinDepth(entry, depth + 1));
  return true;
}

function validPointer(path: string): boolean {
  return path.length <= MAX_POINTER_LENGTH && path.split("/").length <= MAX_POINTER_SEGMENTS
    && parsePointer(path) !== null && !/~(?![01])/u.test(path);
}

/**
 * A write may replace an array item or add the next one, never leave a gap: the renderer
 * would otherwise grow an array of any length from one short write past its end.
 */
function writesWithoutGap(model: unknown, path: string): boolean {
  let current = model;
  for (const segment of parsePointer(path) ?? []) {
    const index = /^\d+$/u.test(segment) ? Number(segment) : null;
    if (Array.isArray(current) || (!isRecord(current) && index !== null)) {
      const length = Array.isArray(current) ? current.length : 0;
      if (index === null || index > length) return false;
      current = Array.isArray(current) ? current[index] : undefined;
    } else {
      current = isRecord(current) ? current[segment] : undefined;
    }
  }
  return true;
}

/** Issues that refuse a message: all but a component drawn as a placeholder. */
function hardIssues(issues: readonly A2uiIssue[]): number {
  return issues.filter((issue) => issue.kind !== "unsupported_component").length;
}

/**
 * Checks one message as a bundle message is checked, then folds it onto `state`; null when it
 * fails. Only the first message of a snapshot creates the surface.
 */
function fold(
  state: A2uiSurfaceState,
  message: unknown,
  first: boolean,
  options: ApplyMessagesOptions,
): A2uiSurfaceState | null {
  if (!isRecord(message) || message.version !== "v1.0" || Object.keys(message).length !== 2) return null;
  const kind = readMessageKind(message);
  if (kind !== "createSurface" && kind !== "updateComponents" && kind !== "updateDataModel") return null;
  if (first !== (kind === "createSurface")) return null;
  const payload = message[kind] as Record<string, unknown>;
  if (typeof payload.surfaceId !== "string" || payload.surfaceId.length === 0) return null;
  if (!first && payload.surfaceId !== state.surfaceId) return null;
  if (kind === "updateDataModel") {
    if (!("value" in payload) || (payload.path !== undefined && typeof payload.path !== "string")) return null;
    const path = payload.path ?? "";
    if (!validPointer(path) || (payload.value !== null && !writesWithoutGap(state.dataModel, path))) return null;
  } else {
    if (!Array.isArray(payload.components)) return null;
    const ids = new Set<string>();
    for (const component of payload.components) {
      if (!isRecord(component) || typeof component.id !== "string" || typeof component.component !== "string") return null;
      if (component.id.length === 0 || component.id.length > MAX_COMPONENT_ID_LENGTH || component.component.length === 0) return null;
      if (ids.has(component.id)) return null;
      ids.add(component.id);
    }
  }
  const next = applyMessages(state, [message as A2uiMessage], options);
  if (hardIssues(next.issues) > (first ? 0 : hardIssues(state.issues)) || !withinDepth(next.dataModel)) return null;
  return next;
}

/** Folds `messages` onto `state`; null when any fails or the result has no root to draw. */
function foldAll(
  state: A2uiSurfaceState,
  messages: readonly unknown[],
  creates: boolean,
  options: ApplyMessagesOptions,
): A2uiSurfaceState | null {
  let next: A2uiSurfaceState | null = state;
  for (const [index, message] of messages.entries()) {
    next = fold(next, message, creates && index === 0, options);
    if (!next) return null;
  }
  return !next.deleted && next.components.root ? next : null;
}

function answerState(state: A2uiSurfaceState): unknown {
  const runtime = isRecord(state.dataModel) ? state.dataModel.runtimeState : undefined;
  return isRecord(runtime) ? runtime.answerState : undefined;
}

const inWidget = (id: string) => id.startsWith("w.");
const inData = (path: string) => path === "/data" || path.startsWith("/data/");

/** Whether every message changes only the Widget that follows a done answer. */
function onlyWidget(messages: readonly unknown[]): boolean {
  return messages.every((message) => {
    if (!isRecord(message)) return false;
    const components = isRecord(message.updateComponents) ? message.updateComponents.components : undefined;
    if (Array.isArray(components)) {
      return components.every((component) => isRecord(component) && typeof component.id === "string" && inWidget(component.id));
    }
    const path = isRecord(message.updateDataModel) ? message.updateDataModel.path : undefined;
    return typeof path === "string" && inData(path);
  });
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((entry, index) => same(entry, b[index]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && same(a[key], b[key]));
}

/** The tree drawn from the root, without the Widget's `w.` components. */
function drawnAnswer(state: A2uiSurfaceState): unknown {
  const visit = (id: string, path: ReadonlySet<string>): unknown => {
    const component = state.components[id];
    if (!component || path.has(id)) return { missing: id };
    const inner = new Set(path).add(id);
    const { children, ...props } = component;
    const drawn = Array.isArray(children)
      ? children.filter((child): child is string => typeof child === "string" && !inWidget(child)).map((child) => visit(child, inner))
      : isChildTemplate(children)
        ? { ...children, template: inWidget(children.componentId) ? null : visit(children.componentId, inner) }
        : children;
    return { ...props, children: drawn };
  };
  return state.rootComponentId ? visit(state.rootComponentId, new Set()) : null;
}

/**
 * Whether `next` is `current` with at most its Widget changed: the catalog, the renderer hints
 * (style pack, mode, frame), the tree drawn outside the `w.` components and the data model
 * outside `/data` are the same. The drawn tree, not every component ever sent, since an update
 * may leave a component no longer drawn that a fresh snapshot of the same answer does not carry.
 */
function differsOnlyInWidget(current: A2uiSurfaceState, next: A2uiSurfaceState): boolean {
  const model = (state: A2uiSurfaceState) => {
    if (!isRecord(state.dataModel)) return state.dataModel;
    const rest = { ...state.dataModel };
    delete rest.data;
    return rest;
  };
  return next.surfaceId === current.surfaceId && next.catalogId === current.catalogId
    && same(next.rendererHints, current.rendererHints)
    && same(drawnAnswer(next), drawnAnswer(current)) && same(model(next), model(current));
}

/** A stream for one place on the page; `options` are those of `applyMessages`. */
export function createSurfaceStream(options: ApplyMessagesOptions = {}): SurfaceStream {
  let shown: A2uiSurfaceState | null = null;
  let revision: number | null = null;
  const listeners = new Set<() => void>();

  function commit(next: A2uiSurfaceState, nextRevision: number): SurfaceStreamResult {
    shown = next;
    revision = nextRevision;
    for (const listener of [...listeners]) listener();
    return { status: "applied", revision: nextRevision };
  }

  function readSnapshot(value: unknown): { state: A2uiSurfaceState; revision: number } | null {
    if (!isRecord(value) || !withinDepth(value) || !readLocalA2uiArtifact(value) || !Array.isArray(value.messages)) return null;
    // A bundle without a revision is revision 0, as on the native SDKs.
    const nextRevision = value.revision === undefined ? 0 : readRevision(value.revision);
    if (nextRevision === null) return null;
    const state = foldAll(createEmptyA2uiState(), value.messages, true, options);
    return state ? { state, revision: nextRevision } : null;
  }

  return {
    snapshot(input) {
      const next = readSnapshot(parse(input));
      if (!next) return { status: "needs_snapshot", reason: shown ? "invalid_update" : "no_snapshot" };
      if (shown && revision !== null && shown.surfaceId === next.state.surfaceId) {
        if (next.revision <= revision) return { status: "ignored", revision };
        // The same rule as an update: a done answer is final, only its Widget can change.
        if (answerState(shown) === "done" && !differsOnlyInWidget(shown, next.state)) {
          return { status: "needs_snapshot", reason: "invalid_update" };
        }
      }
      return commit(next.state, next.revision);
    },

    update(input) {
      if (!shown || revision === null) return { status: "needs_snapshot", reason: "no_snapshot" };
      const update = parse(input);
      if (!isRecord(update) || update.contract_version !== "1.0" || !withinDepth(update)) {
        return { status: "needs_snapshot", reason: "invalid_update" };
      }
      const base = readRevision(update.base_revision);
      const target = readRevision(update.revision);
      const messages = update.messages;
      if (typeof update.surface_id !== "string" || update.surface_id.length === 0 || base === null || target === null
        || target <= base || !Array.isArray(messages) || messages.length === 0) {
        return { status: "needs_snapshot", reason: "invalid_update" };
      }
      if (update.surface_id !== shown.surfaceId) return { status: "needs_snapshot", reason: "surface_mismatch" };
      if (target <= revision) return { status: "ignored", revision };
      if (base !== revision) return { status: "needs_snapshot", reason: "base_mismatch" };
      // A done answer is final; only the Host's refresh of the Widget after it still changes it.
      if (answerState(shown) === "done" && !onlyWidget(messages)) return { status: "needs_snapshot", reason: "invalid_update" };
      const next = foldAll(shown, messages, false, options);
      return next ? commit(next, target) : { status: "needs_snapshot", reason: "invalid_update" };
    },

    getState: () => shown,
    getRevision: () => revision,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
