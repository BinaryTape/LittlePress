import {
  CONTRACT_VERSION,
  type AnswerAction,
  type AnswerCompileRequest,
  type AnswerEntity,
  type AnswerFormat,
  type AnswerSource,
  type JsonObject,
  type SurfaceArtifact,
  type SurfaceUpdate,
} from "@littlepress/contracts";
import { CloudProtocolError, type CloudAnswerCompiler } from "./cloud.js";

/*
 * Whole answers, Host side. The Host's own model writes Markdown; `AnswerStream` sends the
 * text so far to `POST /v1/answers/compile` (one request in flight, the newest text waiting),
 * and turns each compiled artifact into either the first snapshot or a `SurfaceUpdate` for the
 * app that draws it. The app applies updates with `LittlePressSurfaceStream` and asks for a
 * snapshot when it cannot; call `resync()` then.
 */

/*
 * The prompt for an LP-MDX answer. `CloudAnswerCompiler.getAuthoringGuide()` reads the guide;
 * `answerSystemPrompt` puts it together with the Host's own section, which `answerHostSection`
 * renders from the Host's instructions, actions, data and exports. The Python SDK writes the same text
 * (`answer_host_section`, `answer_system_prompt`).
 */

/** How many top-level keys of `data`, and keys of one object, the Host's section describes. */
const MAX_DATA_KEYS = 40;
const MAX_OBJECT_KEYS = 12;
const MAX_DEPTH = 3;
/**
 * What `AnswerCompileRequest.exports` accepts: at most 16 unique JSON Pointers below `/data/`,
 * each at most 512 characters, with no empty segment and only `~0`/`~1` escapes.
 */
const MAX_EXPORTS = 16;
const MAX_EXPORT_LENGTH = 512;
const EXPORT_PATH = /^\/data(?:\/(?:[^/~]|~[01])+)+$/u;

export type AnswerPromptOptions = {
  /** The Host's own instructions for this answer: tone, business rules. */
  instructions?: string | null;
  /** The actions the answer may name; pass the same ones to the compile. */
  actions?: readonly AnswerAction[] | null;
  /** The JSON the answer may read at `/data/…`; pass the same to the compile. */
  data?: JsonObject | null;
  /** The `/data/` paths the reader may save with `<download>`; pass the same to the compile. */
  exports?: readonly string[] | null;
  /** The Host-supplied grounding sources the answer may cite by id. */
  sources?: readonly AnswerSource[] | null;
  /** The Host-supplied entities the answer may tag by id. */
  entities?: readonly AnswerEntity[] | null;
};

/**
 * Object keys in Unicode code-point order, as the Python SDK sorts them. JSON key order is not
 * kept alike: JavaScript puts integer-like keys such as `"1"` first, and its default sort
 * compares UTF-16 code units, not code points.
 */
function sortedKeys(value: Record<string, unknown>): string[] {
  return codePointSorted(Object.keys(value));
}

function codePointSorted(values: readonly string[]): string[] {
  const points = (key: string) => Array.from(key, (character) => character.codePointAt(0)!);
  return [...values].sort((a, b) => {
    const left = points(a);
    const right = points(b);
    for (let at = 0; at < Math.min(left.length, right.length); at += 1) {
      if (left[at] !== right[at]) return left[at] - right[at];
    }
    return left.length - right.length;
  });
}

/**
 * `exports` as given, checked by the rules of `AnswerCompileRequest.exports`, so a bad path
 * fails here rather than on every compile. The Python SDK checks the same rules.
 */
function exportPaths(exports: readonly string[] | null | undefined): string[] {
  if (exports === null || exports === undefined) return [];
  if (typeof exports === "string") throw new TypeError("exports is a list of /data/ paths, not one path.");
  const paths = [...exports];
  if (paths.length > MAX_EXPORTS) throw new TypeError(`exports lists at most ${MAX_EXPORTS} paths.`);
  for (const path of paths as unknown[]) {
    if (typeof path !== "string" || Array.from(path).length > MAX_EXPORT_LENGTH || !EXPORT_PATH.test(path)) {
      throw new TypeError(`exports: ${JSON.stringify(path)} is not a JSON Pointer below /data/ of at most ${MAX_EXPORT_LENGTH} characters.`);
    }
  }
  if (new Set(paths).size !== paths.length) throw new TypeError("exports: export paths must be unique.");
  return paths;
}

function fieldType(schema: unknown): string {
  if (!isRecord(schema)) return "any";
  if ("const" in schema) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) return schema.enum.map((value) => JSON.stringify(value)).join("|");
  if (Array.isArray(schema.type)) return schema.type.map(String).join("|");
  return typeof schema.type === "string" ? schema.type : "any";
}

function payloadFields(schema: JsonObject): string {
  const properties = schema.properties;
  if (!isRecord(properties) || !Object.keys(properties).length) return "{}";
  const needed = new Set(Array.isArray(schema.required) ? schema.required : []);
  const fields = sortedKeys(properties).map((name) => `${name}${needed.has(name) ? "" : "?"}: ${fieldType(properties[name])}`);
  return `{${fields.join(", ")}}`;
}

/** What a JSON value looks like, without its values. */
function shape(value: unknown, depth = 0): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  if (typeof value === "string") return value.startsWith("https://") ? "URL" : "string";
  if (Array.isArray(value)) return value.length ? `list of ${value.length} × ${shape(value[0], depth + 1)}` : "empty list";
  if (isRecord(value)) {
    if (depth >= MAX_DEPTH) return "object";
    const keys = sortedKeys(value);
    const fields = keys.slice(0, MAX_OBJECT_KEYS).map((key) => `${key}: ${shape(value[key], depth + 1)}`);
    if (keys.length > MAX_OBJECT_KEYS) fields.push("…");
    return `{${fields.join(", ")}}`;
  }
  return "any";
}

/**
 * The Host's part of the prompt for an LP-MDX answer, written after the authoring guide: the
 * `instructions` as written, each action an answer may name with its payload fields (`?` marks
 * an optional one), and each top-level key of `data` as a `/data/` path with the shape of its
 * value, never the value itself. Keys are listed in Unicode code-point order at every level,
 * before the lists are cut to their limits. `exports` (the `/data/` paths the reader may save
 * with `<download>`) are listed after the data, as written and in code-point order, only when
 * there are any; a path the compile request would refuse throws a `TypeError`.
 */
function oneLine(value: string): string {
  return value.trim().split(/\s+/u).filter(Boolean).join(" ");
}

export function answerHostSection(options: AnswerPromptOptions = {}): string {
  const lines = ["## From the Host"];
  const instructions = options.instructions?.trim();
  if (instructions) lines.push("", instructions);
  const actions = options.actions ?? [];
  lines.push("", actions.length ? "Actions you may name:" : "Actions: none.");
  for (const action of actions) lines.push(`- \`${action.name}\` ${payloadFields(action.payload_schema)}`);
  const data = options.data ?? {};
  const keys = sortedKeys(data);
  lines.push("", keys.length ? "Data you may read (shapes, not values):" : "Data: none.");
  for (const key of keys.slice(0, MAX_DATA_KEYS)) lines.push(`- \`/data/${escape(key)}\`: ${shape(data[key], 1)}`);
  if (keys.length > MAX_DATA_KEYS) lines.push(`- and ${keys.length - MAX_DATA_KEYS} more`);
  const paths = codePointSorted(exportPaths(options.exports));
  if (paths.length) lines.push("", "Data you may offer for download (with <download>):", ...paths.map((path) => `- \`${path}\``));
  const sources = options.sources ?? [];
  if (sources.length) {
    lines.push("", "Sources you may cite (`<cite source=\"id\"/>`):");
    for (const source of sources) {
      let label: string;
      if (source.kind === "code" && source.path && typeof source.line_start === "number") {
        const range = typeof source.line_end === "number" && source.line_end > source.line_start
          ? `${source.line_start}-${source.line_end}`
          : `${source.line_start}`;
        label = oneLine(`${source.path}:${range}`);
      } else if (source.kind === "file" && source.file_name) {
        label = oneLine(source.file_name);
      } else {
        label = oneLine(source.site ?? source.title);
      }
      lines.push(`- \`${source.id}\`: ${oneLine(source.title)} (${label})`);
    }
  }
  const entities = options.entities ?? [];
  if (entities.length) {
    lines.push("", "Entities you may tag (`<entity id=\"id\"/>`):");
    for (const entity of entities) lines.push(`- \`${entity.id}\`: ${oneLine(entity.name)} (${oneLine(entity.category)})`);
  }
  return `${lines.join("\n")}\n`;
}

/** The system prompt section for an LP-MDX answer: the guide, then the Host's section. */
export function answerSystemPrompt(guide: string, options: AnswerPromptOptions = {}): string {
  return `${guide.trimEnd()}\n\n${answerHostSection(options)}`;
}

/** The shortest gap between two compile requests; slower compiles set a slower pace. */
export const DEFAULT_ANSWER_INTERVAL_MS = 150;
/**
 * A compile starts no sooner than this many times the last one took after that one started, so
 * compiling a long answer keeps at most this share of the compiler busy (1 / ANSWER_PACE).
 */
const ANSWER_PACE = 2;
/** The longest the pace may stretch the gap, so one slow compile cannot freeze the live view. */
const MAX_ANSWER_INTERVAL_MS = 2_000;

type Create = { surfaceId: string; catalogId: string; components: JsonObject[]; dataModel?: unknown };

function createOf(artifact: SurfaceArtifact): Create {
  const create = artifact.messages[0]?.createSurface;
  if (!create || typeof create !== "object") throw new CloudProtocolError("An answer artifact starts with one createSurface.");
  return create as unknown as Create;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function escape(token: string): string {
  return token.replace(/~/gu, "~0").replace(/\//gu, "~1");
}

function unescape(token: string): string {
  return token.replace(/~1/gu, "/").replace(/~0/gu, "~");
}

// The renderer's JSON Pointer rules (renderer-web `pointer.ts`), so a Widget folds here as it
// draws there: a missing container is an array when the next token is a number, `-` appends.
const index = (token: string) => /^\d+$/u.test(token);

function readToken(container: unknown, token: string): unknown {
  if (Array.isArray(container)) return index(token) ? container[Number(token)] : undefined;
  return isRecord(container) ? container[token] : undefined;
}

function cloneContainer(container: unknown, next: string): unknown[] | Record<string, unknown> {
  if (Array.isArray(container)) return [...container];
  if (isRecord(container)) return { ...container };
  return index(next) ? [] : {};
}

function assign(container: unknown[] | Record<string, unknown>, token: string, value: unknown): void {
  if (Array.isArray(container)) container[token === "-" ? container.length : Number(token)] = value;
  else container[token] = value;
}

/** `root` with `value` written at `pointer`; `null` deletes, as an A2UI data update does. */
function writePointer(root: unknown, pointer: string, value: unknown): unknown {
  const path = pointer === "/" ? "" : pointer;
  if (path === "") return value === null ? {} : value;
  if (!path.startsWith("/")) return root;
  const tokens = path.slice(1).split("/").map(unescape);
  const result = cloneContainer(root, tokens[0]);
  let cursor = result;
  for (let position = 0; position < tokens.length - 1; position += 1) {
    const child = cloneContainer(readToken(cursor, tokens[position]), tokens[position + 1]);
    assign(cursor, tokens[position], child);
    cursor = child;
  }
  const last = tokens[tokens.length - 1];
  if (value !== null) assign(cursor, last, value);
  else if (Array.isArray(cursor)) {
    const at = Number(last);
    if (Number.isInteger(at) && at >= 0 && at < cursor.length) cursor.splice(at, 1);
  } else delete cursor[last];
  return result;
}

/** The value at `pointer` in `root`, or `undefined` when there is none. */
function readPointer(root: unknown, pointer: string): unknown {
  const path = pointer === "/" ? "" : pointer;
  if (path === "") return root;
  if (!path.startsWith("/")) return undefined;
  let cursor = root;
  for (const token of path.slice(1).split("/").map(unescape)) cursor = readToken(cursor, token);
  return cursor;
}

/**
 * The surface an `AnswerSession` has drawn so far, kept as the app holds it: components by id
 * and the data model. Folding a message costs what it carries, so a growing answer never pays
 * for the whole surface until something needs it as one artifact.
 */
class SurfaceFold {
  readonly #envelope: SurfaceArtifact;
  readonly #settings: string;
  readonly #components: Map<string, JsonObject>;
  #dataModel: unknown;
  revision: number;

  constructor(artifact: SurfaceArtifact) {
    const create = createOf(artifact);
    this.#envelope = artifact;
    this.#settings = JSON.stringify(surfaceSettings(create));
    this.#components = new Map(create.components.map((component) => [String(component.id), component]));
    this.#dataModel = create.dataModel ?? {};
    this.revision = artifact.revision;
  }

  /**
   * The messages of `frames` that change the surface, folded in; `null` when one cannot be
   * folded (another surface or catalog, or a message other than these three).
   */
  apply(surfaceId: string, frames: readonly JsonObject[]): JsonObject[] | null {
    // Check the whole batch before folding any of it, so a refused batch leaves the fold as it was.
    for (const frame of frames) {
      // One message per frame, so the surface checked below is the only one it writes.
      if (!isRecord(frame) || ["createSurface", "updateComponents", "updateDataModel"].filter((key) => key in frame).length !== 1) return null;
      const create = frame.createSurface as unknown as Create | undefined;
      const target = (create ?? frame.updateComponents ?? frame.updateDataModel) as { surfaceId?: string } | undefined;
      if (!isRecord(target) || target.surfaceId !== surfaceId) return null;
      if (create && JSON.stringify(surfaceSettings(create)) !== this.#settings) return null;
      const components = create ? create.components : (frame.updateComponents as { components?: unknown } | undefined)?.components;
      if ((create || frame.updateComponents) && !(Array.isArray(components) && components.every((c) => isRecord(c) && typeof c.id === "string"))) return null;
      const path = (frame.updateDataModel as { path?: unknown } | undefined)?.path;
      // A pointer below the root: only a whole snapshot may replace or clear the root of the data model.
      if (frame.updateDataModel && !(typeof path === "string" && path.startsWith("/") && path !== "/")) return null;
    }
    const changed = new Map<string, JsonObject>();
    const writes: { path: string; value: unknown }[] = [];
    const replaced = new Map<string, JsonObject | undefined>();
    const dataModel = this.#dataModel;
    try {
      for (const frame of frames) {
        const create = frame.createSurface as unknown as Create | undefined;
        const components = frame.updateComponents as { components: JsonObject[] } | undefined;
        const write = frame.updateDataModel as { path: string; value?: unknown } | undefined;
        // The session starts its own surface; only its components are news here.
        for (const component of create?.components ?? components?.components ?? []) this.#component(component, changed, replaced);
        if (write) {
          const value = write.value ?? null;
          const current = readPointer(this.#dataModel, write.path);
          if (value === null ? current === undefined : same(current, value)) continue;
          this.#dataModel = writePointer(this.#dataModel, write.path, value);
          writes.push({ path: write.path, value });
        }
      }
    } catch {
      // Whatever the batch folded before it failed goes back, so the fold stays what the app holds.
      for (const [id, previous] of replaced) {
        if (previous === undefined) this.#components.delete(id);
        else this.#components.set(id, previous);
      }
      this.#dataModel = dataModel;
      return null;
    }
    const messages: JsonObject[] = [];
    if (changed.size) {
      messages.push({ version: "v1.0", updateComponents: { surfaceId, components: [...changed.values()] } } as unknown as JsonObject);
    }
    for (const write of writes) {
      messages.push({ version: "v1.0", updateDataModel: { surfaceId, path: write.path, value: write.value } } as unknown as JsonObject);
    }
    return messages;
  }

  #component(component: JsonObject, changed: Map<string, JsonObject>, replaced: Map<string, JsonObject | undefined>): void {
    const id = component.id as string;
    const previous = this.#components.get(id);
    if (same(previous, component)) return;
    if (!replaced.has(id)) replaced.set(id, previous);
    this.#components.set(id, component);
    changed.set(id, component);
  }

  /**
   * The surface as one artifact at `revision`, the envelope of the last compiled artifact
   * around it. Its `diagnostics` described that compile, not this text, so they are left out.
   */
  artifact(requestId: string): SurfaceArtifact {
    const create = createOf(this.#envelope);
    const artifact: SurfaceArtifact = {
      ...this.#envelope,
      request_id: requestId,
      revision: this.revision,
      messages: [{
        ...this.#envelope.messages[0],
        createSurface: { ...create, components: [...this.#components.values()], dataModel: this.#dataModel },
      } as unknown as JsonObject],
    };
    delete artifact.diagnostics;
    return artifact;
  }
}

/** A Widget's `/data` after all of its messages, as the compiler folds them into the answer. */
function widgetData(widget: SurfaceArtifact): unknown {
  let model: unknown = {};
  for (const message of widget.messages) {
    const create = message.createSurface as { dataModel?: unknown } | undefined;
    const update = message.updateDataModel as { path?: string; value?: unknown } | undefined;
    if (create) model = create.dataModel ?? {};
    else if (update) model = writePointer(model, update.path ?? "", update.value ?? null);
  }
  return isRecord(model) ? model.data : undefined;
}

/**
 * The answer's `/data` once its Widget's data goes from `before` to `after` (`undefined` is no
 * `data` at all). An LP-MDX answer keeps its own keys in `/data` next to the Widget's (the
 * compiler merges them and refuses a key both use). A refresh replaces only the Widget's keys
 * and keeps the answer's; a refreshed Widget that now uses one of the answer's keys is refused,
 * as the compiler refuses it.
 */
function refreshedData(current: unknown, before: unknown, after: unknown): unknown {
  const widgetKeys = new Set(isRecord(before) ? Object.keys(before) : []);
  const own: Record<string, unknown> = {};
  if (isRecord(current) && (before === undefined || isRecord(before))) {
    for (const [key, value] of Object.entries(current)) if (!widgetKeys.has(key)) own[key] = value;
  }
  if (!Object.keys(own).length) return after;
  if (after === undefined) return own;
  if (!isRecord(after)) throw new Error("refreshWidget(): the Widget's data would replace the answer's `/data`.");
  const shared = Object.keys(own).filter((key) => key in after).sort();
  if (shared.length) throw new Error(`refreshWidget(): the Widget's data \`/data/${shared[0]}\` would replace the answer's.`);
  return { ...own, ...after };
}

/**
 * Data-model writes that turn `before` into `after`, or `false` when only a whole snapshot can.
 * A write of `null` deletes a field, so a field that becomes `null` is written with its whole
 * parent object instead; at the root that would replace the whole model, which a finished
 * answer refuses, so it needs a snapshot.
 */
function dataWrites(before: unknown, after: unknown, path: string, out: { path: string; value: unknown }[]): boolean {
  if (same(before, after)) return true;
  if (!isRecord(before) || !isRecord(after)) {
    if (path === "") return false;
    out.push({ path, value: after });
    return true;
  }
  const becomesNull = Object.keys(after).some((key) => after[key] === null && !(key in before && before[key] === null));
  if (becomesNull) {
    if (path === "") return false;
    out.push({ path, value: after });
    return true;
  }
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const child = `${path}/${escape(key)}`;
    if (!(key in after)) out.push({ path: child, value: null });
    else if (!dataWrites(before[key], after[key], child, out)) return false;
  }
  return true;
}

/** Everything `createSurface` says besides its components and data: catalog, renderer hints. */
function surfaceSettings(create: Create): unknown {
  const settings: Record<string, unknown> = { ...(create as unknown as Record<string, unknown>) };
  delete settings.components;
  delete settings.dataModel;
  return settings;
}

/**
 * The update that turns `previous` into `next`, or `"snapshot"` when it cannot be expressed
 * as updates of the same surface (another surface, catalog or renderer hints, a field of the
 * root that becomes `null`), or `null` when nothing changed. Both are compile results: one
 * `createSurface` each.
 */
export function diffArtifacts(previous: SurfaceArtifact, next: SurfaceArtifact): SurfaceUpdate | "snapshot" | null {
  const before = createOf(previous);
  const after = createOf(next);
  // Updates carry only components and data: anything else createSurface says (the catalog, the
  // renderer hints such as mode or style pack) changes only with a snapshot.
  if (previous.surface_id !== next.surface_id || next.revision <= previous.revision
    || previous.messages.length !== 1 || next.messages.length !== 1
    || !same(surfaceSettings(before), surfaceSettings(after))) {
    return "snapshot";
  }
  const old = new Map(before.components.map((component) => [String(component.id), component]));
  const changed = after.components.filter((component) => !same(old.get(String(component.id)), component));
  const writes: { path: string; value: unknown }[] = [];
  if (!dataWrites(before.dataModel ?? {}, after.dataModel ?? {}, "", writes)) return "snapshot";
  if (!changed.length && !writes.length) return null;
  const messages: JsonObject[] = [];
  if (changed.length) {
    messages.push({ version: "v1.0", updateComponents: { surfaceId: next.surface_id, components: changed } } as unknown as JsonObject);
  }
  for (const write of writes) {
    messages.push({ version: "v1.0", updateDataModel: { surfaceId: next.surface_id, path: write.path, value: write.value } } as unknown as JsonObject);
  }
  return {
    contract_version: CONTRACT_VERSION,
    surface_id: next.surface_id,
    base_revision: previous.revision,
    revision: next.revision,
    messages,
  };
}

/** The longest id the contracts accept. */
const MAX_ID_LENGTH = 160;

/** `<surface>.r<revision>`, the surface part shortened when the whole would be too long. */
function defaultRequestId(surfaceId: string, revision: number): string {
  const suffix = `.r${revision}`;
  return `${surfaceId.slice(0, MAX_ID_LENGTH - suffix.length)}${suffix}`;
}

/** The settings of one answer that stay the same while it streams: everything but its text. */
export type AnswerSessionRequest = Pick<AnswerCompileRequest, "surface_id" | "locale" | "format" | "actions" | "data" | "exports" | "sources" | "entities">;

/** One answer compiled as it grows, by a compiler that keeps what it compiled so far. */
export interface AnswerSession {
  /**
   * Compile `delta`, the text after everything fed so far. Resolves with the A2UI messages
   * (`createSurface`, `updateComponents`, `updateDataModel`) that bring the surface up to date,
   * or `null` once this answer can no longer be compiled this way (the stream then compiles
   * the whole text instead, as it does with `compile()` alone).
   */
  feed(delta: string): Promise<JsonObject[] | null>;
  /** Release what the session keeps; it is not fed again. */
  close(): void;
}

/**
 * A compiler that can also compile an answer as it grows: each `feed()` costs the new text,
 * not the whole answer. `AnswerStream` uses it while the answer streams; the first snapshot and
 * the finished answer still come from `compile()`.
 */
export interface IncrementalAnswerCompiler {
  open(request: AnswerSessionRequest): AnswerSession;
}

export type AnswerStreamOptions = {
  /**
   * Compiles the text so far. A compiler that also has `open()` (`IncrementalAnswerCompiler`)
   * is fed only the new text between the first snapshot and `finish()`.
   */
  compiler: Pick<CloudAnswerCompiler, "compile"> & Partial<IncrementalAnswerCompiler>;
  surfaceId: string;
  locale: string;
  /** This turn's Widget artifact; joined to the answer only when it is done. */
  widget?: SurfaceArtifact;
  /** `"lp-mdx"` compiles component tags; defaults to `"markdown"`. */
  format?: AnswerFormat;
  /**
   * The Host actions, JSON, downloadable `/data/` paths, sources and entities an LP-MDX answer
   * may use, sent with every compile.
   */
  actions?: AnswerAction[];
  data?: JsonObject;
  exports?: readonly string[];
  sources?: AnswerSource[];
  entities?: AnswerEntity[];
  minIntervalMs?: number;
  createRequestId?: (revision: number) => string;
  /** For tests: when to run the next compile. */
  schedule?: (run: () => void, delayMs: number) => unknown;
  now?: () => number;
};

type SnapshotListener = (artifact: SurfaceArtifact) => void;
type UpdateListener = (update: SurfaceUpdate) => void;

/**
 * Sends the answer as it grows and hands the app snapshots and updates. One compile is in
 * flight at a time; text that arrives meanwhile waits, and only the newest text is sent next.
 * Updates are computed against the last artifact actually handed out, never one that was not.
 *
 * An artifact that brings a script-block program the Host has not been handed yet (an asset
 * key in `scripts` not seen before) is always handed out as a snapshot, so the Host receives
 * the program's bytes in the same callback as the block that runs it, and can store them before
 * it forwards the snapshot to the app.
 */
export class AnswerStream {
  readonly #options: AnswerStreamOptions;
  readonly #snapshotListeners: SnapshotListener[] = [];
  readonly #updateListeners: UpdateListener[] = [];
  #text = "";
  #revision = 0;
  #inFlight = false;
  #pending = false;
  /** Which scheduled compile may still run: a newer schedule or an early start retires older ones. */
  #timer = 0;
  #waiting = false;
  #finishing: { resolve: (artifact: SurfaceArtifact) => void; reject: (error: unknown) => void } | null = null;
  #done = false;
  #disposed = false;
  #lastSent: SurfaceArtifact | null = null;
  #latest: SurfaceArtifact | null = null;
  #lastStarted = -Infinity;
  /** How long the last compile took, request to artifact (or failure). */
  #lastTook = 0;
  #widgetRevision: number | null = null;
  /** The Widget's `/data` as last handed out, so a refresh knows which keys are its own. */
  #widgetData: unknown = undefined;
  /** Asset keys of the script-block programs handed out so far, in snapshots. */
  readonly #handedScripts = new Set<string>();
  /** `undefined` until the first snapshot; `null` once the stream compiles whole text only. */
  #session: AnswerSession | null | undefined = undefined;
  /** How much of `#text` the session has been fed. */
  #fed = 0;
  /** The surface the session has drawn on top of the last artifact handed out. */
  #fold: SurfaceFold | null = null;

  constructor(options: AnswerStreamOptions) {
    this.#options = options;
  }

  onSnapshot(listener: SnapshotListener): void { this.#snapshotListeners.push(listener); }
  onUpdate(listener: UpdateListener): void { this.#updateListeners.push(listener); }

  /** Add model text. Sends at most one compile at a time, no faster than `minIntervalMs` and no sooner than twice the last compile took after it started. */
  append(text: string): void {
    if (this.#disposed || this.#done) return;
    this.#text += text;
    this.#request();
  }

  /** The model is done: compile once more with `done` and resolve with the final artifact. */
  finish(): Promise<SurfaceArtifact> {
    if (this.#disposed) return Promise.reject(new Error("The answer stream was cancelled."));
    if (this.#finishing) return Promise.reject(new Error("finish() was already called."));
    this.#done = true;
    return new Promise((resolve, reject) => {
      this.#finishing = { resolve, reject };
      this.#request(true);
    });
  }

  /**
   * The Widget after the finished answer was refreshed (the artifact `updateData` returns): hand
   * the app its new data as an update of the answer, on top of the last revision handed out.
   * Only the Widget's `/data` changes, which a done answer still takes; returns the update, or
   * `null` when the data is the same or the refresh is not newer than the last one taken. It
   * must be the same Widget: its request, run and surface. Attach the refreshed artifact with
   * `attachAnswer` so its actions carry its new revision.
   */
  refreshWidget(widget: SurfaceArtifact): SurfaceUpdate | null {
    const current = this.#lastSent;
    const state = current ? (createOf(current).dataModel as { runtimeState?: { answerState?: unknown } } | undefined) : undefined;
    if (this.#disposed || !current || state?.runtimeState?.answerState !== "done" || this.#finishing) {
      throw new Error("refreshWidget() needs a finished answer.");
    }
    const original = this.#options.widget;
    if (!original || widget.surface_id !== original.surface_id || widget.request_id !== original.request_id
      || widget.run_id !== original.run_id) {
      throw new Error("refreshWidget() takes the Widget this answer was compiled with.");
    }
    // A late or repeated refresh is not newer than the Widget already handed out: nothing to send.
    if (widget.revision <= (this.#widgetRevision ?? original.revision)) return null;
    const next = JSON.parse(JSON.stringify(current)) as SurfaceArtifact;
    // After everything sent so far, whatever the compiles numbered.
    next.revision = Math.max(this.#revision, current.revision) + 1;
    const model = createOf(next).dataModel as Record<string, unknown>;
    const before = this.#widgetRevision === null ? widgetData(original) : this.#widgetData;
    const after = widgetData(widget);
    // Throws before anything changes when the Widget now uses one of the answer's keys.
    const data = refreshedData("data" in model ? model.data : undefined, before, after);
    this.#widgetRevision = widget.revision;
    this.#widgetData = after;
    if (data === undefined) delete model.data;
    else model.data = data;
    const update = diffArtifacts(current, next);
    if (update === null) return null;
    this.#revision = next.revision;
    this.#latest = next;
    this.#handOut(next);
    return update === "snapshot" ? null : update;
  }

  /** The app asked for a snapshot: hand out the newest artifact whole. */
  resync(): void {
    if (this.#disposed) return;
    this.#settle();
    const latest = this.#latest ?? this.#lastSent;
    if (latest) this.#snapshot(latest);
  }

  /** Stop: no more requests and no more callbacks. */
  cancel(): void {
    this.#disposed = true;
    this.#closeSession();
    this.#finishing?.reject(new Error("The answer stream was cancelled."));
    this.#finishing = null;
  }

  #request(immediate = false): void {
    if (this.#inFlight && immediate && this.#waiting) {
      // The next compile is only waiting for its turn, and nothing is being compiled: start now.
      this.#timer += 1;
      this.#waiting = false;
      this.#pending = false;
      void this.#send();
      return;
    }
    if (this.#inFlight) { this.#pending = true; return; }
    const now = this.#now();
    const wait = immediate ? 0 : Math.max(0, this.#lastStarted + this.#interval() - now);
    this.#inFlight = true;
    this.#pending = false;
    const schedule = this.#options.schedule ?? ((run: () => void, delay: number) => setTimeout(run, delay));
    const timer = ++this.#timer;
    this.#waiting = true;
    schedule(() => {
      if (timer !== this.#timer) return;
      this.#waiting = false;
      void this.#send();
    }, wait);
  }

  /** A monotonic clock by default, so a wall-clock jump cannot stretch the pace. */
  #now(): number {
    return this.#options.now?.() ?? globalThis.performance.now();
  }

  #interval(): number {
    const shortest = this.#options.minIntervalMs ?? DEFAULT_ANSWER_INTERVAL_MS;
    // A zero `minIntervalMs` sends the newest text as soon as the last compile returns.
    return shortest <= 0 ? 0 : Math.max(shortest, Math.min(ANSWER_PACE * this.#lastTook, MAX_ANSWER_INTERVAL_MS));
  }

  async #send(): Promise<void> {
    if (this.#disposed) return;
    this.#lastStarted = this.#now();
    const done = this.#done;
    let session: AnswerSession | null = null;
    if (!done) {
      try {
        session = this.#openSession();
      } catch {
        // A compiler that cannot open a session still compiles whole text.
        this.#session = null;
      }
    }
    if (session && await this.#feedSession(session)) {
      if (this.#disposed) return;
      this.#inFlight = false;
      if (this.#done && this.#finishing) this.#request(true);
      else if (this.#pending) this.#request();
      return;
    }
    if (this.#disposed) return;
    // The finished answer, and any answer the session gave up on, comes from one whole compile.
    if (done) this.#closeSession();
    const revision = ++this.#revision;
    const request: AnswerCompileRequest = {
      contract_version: CONTRACT_VERSION,
      request_id: this.#options.createRequestId?.(revision) ?? defaultRequestId(this.#options.surfaceId, revision),
      surface_id: this.#options.surfaceId,
      revision,
      answer: this.#text,
      done,
      locale: this.#options.locale,
      ...(done && this.#options.widget ? { widget: this.#options.widget } : {}),
      ...(this.#options.format && this.#options.format !== "markdown" ? { format: this.#options.format } : {}),
      ...(this.#options.actions ? { actions: this.#options.actions } : {}),
      ...(this.#options.data ? { data: this.#options.data } : {}),
      ...(this.#options.exports ? { exports: [...this.#options.exports] } : {}),
      ...(this.#options.sources ? { sources: this.#options.sources } : {}),
      ...(this.#options.entities ? { entities: this.#options.entities } : {}),
    };
    try {
      let artifact: SurfaceArtifact;
      try {
        artifact = await this.#options.compiler.compile(request);
      } catch (error) {
        // A failed compile (a timeout, a dropped connection) says nothing about how long the
        // next one takes, so the pace falls back to `minIntervalMs`.
        this.#lastTook = 0;
        throw error;
      }
      this.#lastTook = this.#now() - this.#lastStarted;
      if (this.#disposed) return;
      if (!this.#latest || artifact.revision > this.#latest.revision) this.#latest = artifact;
      this.#handOut(artifact);
      if (done) {
        this.#finishing?.resolve(artifact);
        this.#finishing = null;
        this.#inFlight = false;
        return;
      }
    } catch (error) {
      if (this.#disposed) return;
      if (done) {
        this.#finishing?.reject(error);
        this.#finishing = null;
        this.#inFlight = false;
        return;
      }
      // A failed in-progress compile is skipped; the next text (or finish) sends again.
    }
    this.#inFlight = false;
    if (this.#done && this.#finishing) this.#request(true);
    else if (this.#pending) this.#request();
  }

  /**
   * Feed the session the text it has not seen and hand the app what changed. `false` when the
   * session gave up or failed, and the caller compiles the whole text instead.
   */
  async #feedSession(session: AnswerSession): Promise<boolean> {
    const delta = this.#text.slice(this.#fed);
    this.#fed = this.#text.length;
    let frames: JsonObject[] | null;
    try {
      frames = await session.feed(delta);
    } catch {
      // A session that failed may have dropped what it compiled: whole compiles from here on.
      frames = null;
    }
    this.#lastTook = this.#now() - this.#lastStarted;
    if (this.#disposed) return true;
    const fold = this.#fold!;
    let messages: JsonObject[] | null = null;
    try {
      messages = frames === null ? null : fold.apply(this.#options.surfaceId, frames);
    } catch {
      // Frames that cannot be read are a session that gave up.
    }
    if (messages === null) {
      this.#closeSession();
      return false;
    }
    if (!messages.length) return true;
    const update: SurfaceUpdate = {
      contract_version: CONTRACT_VERSION,
      surface_id: this.#options.surfaceId,
      base_revision: fold.revision,
      revision: ++this.#revision,
      messages,
    };
    fold.revision = update.revision;
    // The newest surface is the fold now; `#settle()` turns it into an artifact when one is needed.
    this.#latest = null;
    try {
      for (const listener of this.#updateListeners) listener(update);
    } catch {
      // As with a whole compile: a failing listener skips this update, never the next text.
    }
    return true;
  }

  #openSession(): AnswerSession | null {
    if (this.#session !== undefined) return this.#session;
    const open = this.#options.compiler.open;
    // The first snapshot comes from `compile()`, so the session starts from a whole artifact.
    if (!this.#lastSent) return null;
    if (typeof open !== "function") {
      this.#session = null;
      return null;
    }
    this.#session = open.call(this.#options.compiler, {
      surface_id: this.#options.surfaceId,
      locale: this.#options.locale,
      ...(this.#options.format && this.#options.format !== "markdown" ? { format: this.#options.format } : {}),
      ...(this.#options.actions ? { actions: this.#options.actions } : {}),
      ...(this.#options.data ? { data: this.#options.data } : {}),
      ...(this.#options.exports ? { exports: [...this.#options.exports] } : {}),
      ...(this.#options.sources ? { sources: this.#options.sources } : {}),
      ...(this.#options.entities ? { entities: this.#options.entities } : {}),
    });
    this.#fed = 0;
    this.#fold = new SurfaceFold(this.#lastSent);
    return this.#session;
  }

  #closeSession(): void {
    this.#settle();
    this.#session?.close();
    this.#session = null;
  }

  /** The session's surface becomes the last artifact handed out, for diffs and snapshots. */
  #settle(): void {
    const fold = this.#fold;
    if (!fold || !this.#lastSent || fold.revision <= this.#lastSent.revision) return;
    const requestId = this.#options.createRequestId?.(fold.revision) ?? defaultRequestId(this.#options.surfaceId, fold.revision);
    this.#lastSent = fold.artifact(requestId);
    if (!this.#latest || this.#lastSent.revision > this.#latest.revision) this.#latest = this.#lastSent;
  }

  #snapshot(artifact: SurfaceArtifact): void {
    this.#lastSent = artifact;
    for (const script of artifact.scripts ?? []) this.#handedScripts.add(script.asset_key);
    for (const listener of this.#snapshotListeners) listener(artifact);
  }

  #handOut(artifact: SurfaceArtifact): void {
    this.#settle();
    if (!this.#lastSent) {
      this.#snapshot(artifact);
      return;
    }
    if (artifact.revision <= this.#lastSent.revision) return;
    const update = diffArtifacts(this.#lastSent, artifact);
    if (update === null) return; // Nothing changed: the base stays the last artifact handed out.
    const bringsScripts = (artifact.scripts ?? []).some((script) => !this.#handedScripts.has(script.asset_key));
    if (update === "snapshot" || bringsScripts) {
      // A block whose program the Host does not have yet comes with that program.
      this.#snapshot(artifact);
      return;
    }
    this.#lastSent = artifact;
    for (const listener of this.#updateListeners) listener(update);
  }
}
