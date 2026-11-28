// Compile a whole answer, optionally followed by this turn's Widget, into one Surface.
// Ported from generation/src/littlepress_generation/answer/compiler.py.
//
// The Host's answer is compiled without a model, so it costs nothing to generate. It is Markdown, or
// LP-MDX (Markdown with component tags, see `mdx.ts`). A Widget from the existing Widget API is placed
// after the answer as its last block.

import { AnswerCompileError, checkMessages } from './checks.js';
import type { Json } from './markdown.js';
import type { AnswerAction, AnswerEntity, AnswerSource } from './mdx.js';
import type { ScriptChecker } from './scripts.js';
import { ROOT_ID, compilePartial, rootComponent, type AnswerFormat, type Message } from './streaming.js';
import type { Typesetter } from './typeset.js';

export const WIDGET_PREFIX = 'w.';
const REFERENCE_KEYS: readonly string[] = ['children'];

export interface CompileAnswerOptions {
  surfaceId: string;
  catalogId: string;
  widgetMessages?: Message[] | null;
  /** Defaults to true. */
  done?: boolean;
  format?: AnswerFormat;
  actions?: readonly AnswerAction[] | null;
  data?: Json | null;
  exports?: readonly string[] | null;
  sources?: readonly AnswerSource[] | null;
  entities?: readonly AnswerEntity[] | null;
  scripts?: ScriptChecker;
  typesetter?: Typesetter;
}

export interface AnswerBundle {
  messages: Message[];
  /** LP-MDX only: where its tags fell back to text. */
  diagnostics?: Record<string, string>[];
  /** LP-MDX only: the compiled program of each drawn script block, by asset key. */
  scripts?: Map<string, Uint8Array>;
}

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Return `{messages: [createSurface]}` for the answer so far.
 *
 * With `done` the answer is finished: every block is complete and `answerState` is `done` (history replay
 * uses this). Without it, the last block is still open, exactly as the stream would show it, and
 * `answerState` is `streaming`. An `lp-mdx` answer also returns `diagnostics`, where its tags fell back to
 * text, and `scripts`, the compiled program of each drawn script block by asset key (`scripts` checks
 * them, `typesetter` typesets its formulas; each the process default when omitted).
 */
export async function compileAnswer(markdown: string, options: CompileAnswerOptions): Promise<AnswerBundle> {
  const done = options.done ?? true;
  const format = options.format ?? 'markdown';
  const compiled = await compilePartial(markdown, {
    final: done, format, actions: options.actions, data: options.data, sources: options.sources,
    entities: options.entities, exports: options.exports, scripts: options.scripts,
    typesetter: options.typesetter,
  });
  let components: Json[] = [rootComponent([...compiled.top]), ...compiled.ordered()];
  let dataModel: Json = { runtimeState: { answerState: done ? 'done' : 'streaming' } };
  Object.assign(dataModel, structuredClone(compiled.data));
  if (options.widgetMessages?.length) {
    [components, dataModel] = appendWidget(components, dataModel, options.widgetMessages);
  }
  const bundle: AnswerBundle = {
    messages: checkMessages([{
      version: 'v1.0',
      createSurface: { surfaceId: options.surfaceId, catalogId: options.catalogId, components, dataModel },
    }]),
  };
  if (format === 'lp-mdx') {
    bundle.diagnostics = compiled.diagnostics;
    bundle.scripts = new Map(compiled.scripts);
  }
  return bundle;
}

/**
 * Put a compiled Widget after the answer as its last block.
 *
 * The Widget's component ids move under `w.` (and so do its `children` lists and list templates'
 * `componentId`), but its data stays where it was: the Widget's data model is merged into the answer's at
 * the root. Every binding, an input's `valuePath` and an action's context therefore keep reading and
 * writing the same place, inside the `/data` boundary the renderers allow writes to. A Markdown answer
 * only uses `/runtimeState`; an LP-MDX answer may also use `/answer` (image addresses and options) and
 * `/data` (what its components read of the Host's data, and their local state). The two `runtimeState`
 * objects are merged, so are the two `data` objects as long as no key is in both, and any other name both
 * use is refused.
 */
export function appendWidget(components: Json[], dataModel: Json, widgetMessages: Message[]): [Json[], Json] {
  const [finalComponents, widgetData] = foldMessages(widgetMessages);
  const widgetComponents: Json[] = [];
  for (const component of finalComponents) {
    const { id: _id, ...rest } = component;
    widgetComponents.push({ id: WIDGET_PREFIX + String(component.id), ...move(rest) });
  }
  const ids = finalComponents.map((component) => String(component.id));
  const widgetRoot = ids.length ? WIDGET_PREFIX + (ids.includes('root') ? 'root' : ids[0]) : null;
  const root = components.find((component) => component.id === ROOT_ID);
  if (root === undefined) throw new Error('the answer has no root component');
  if (widgetRoot !== null) root.children = [...root.children, widgetRoot];
  const data: Json = structuredClone(dataModel);
  for (const [name, value] of Object.entries(widgetData)) {
    const existing = Object.hasOwn(data, name) ? data[name] : {};
    if (name === 'runtimeState' && isObject(value) && isObject(existing)) {
      data[name] = { ...value, ...existing };
    } else if (name === 'data' && isObject(value) && isObject(existing)) {
      const shared = Object.keys(value).filter((key) => Object.hasOwn(existing, key)).sort();
      if (shared.length) throw new AnswerCompileError(`the Widget's data \`/data/${shared[0]}\` would replace the answer's`);
      data[name] = { ...existing, ...value };
    } else if (Object.hasOwn(data, name)) {
      throw new AnswerCompileError(`the Widget's data \`/${name}\` would replace the answer's`);
    } else {
      data[name] = value;
    }
  }
  return [[...components, ...widgetComponents], data];
}

/**
 * The components and data a renderer would hold after every message, in order.
 *
 * A Widget's messages may refresh its title, prices or state after it was created; the answer takes the
 * Widget as it finally is, never its first frame.
 */
export function foldMessages(messages: Message[]): [Json[], Json] {
  let components = new Map<string, Json>();
  let data: any = {};
  for (const message of messages) {
    if ('createSurface' in message) {
      const create = message.createSurface;
      components = new Map((create.components ?? []).map((c: Json) => [String(c.id), structuredClone(c)]));
      data = structuredClone(create.dataModel || {});
    } else if ('updateComponents' in message) {
      for (const component of message.updateComponents.components ?? []) {
        components.set(String(component.id), structuredClone(component));
      }
    } else if ('updateDataModel' in message) {
      const update = message.updateDataModel;
      data = setPointer(data, String(update.path ?? ''), structuredClone(update.value ?? null));
    } else if ('deleteSurface' in message) {
      throw new AnswerCompileError("the Widget's messages delete its surface");
    }
  }
  if (!isObject(data)) throw new AnswerCompileError("the Widget's data model is not an object");
  return [[...components.values()], data];
}

/** RFC 6901 segments: `""` is the whole model, `"/"` the key named `""`. */
function segments(pointer: string): string[] | null {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) return null;
  return pointer.slice(1).split('/').map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
}

const isIndex = (segment: string): boolean => /^\d+$/.test(segment);

function read(container: unknown, segment: string): unknown {
  if (Array.isArray(container)) return isIndex(segment) && Number(segment) < container.length ? container[Number(segment)] : null;
  return isObject(container) && Object.hasOwn(container, segment) ? container[segment] : null;
}

function clone(container: unknown, nextSegment: string | null): any {
  if (Array.isArray(container)) return [...container];
  if (isObject(container)) return { ...container };
  // A missing container on the way: a numeric next segment makes it a list.
  return nextSegment !== null && isIndex(nextSegment) ? [] : {};
}

function setKey(container: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(container, key, { value, writable: true, enumerable: true, configurable: true });
}

function assign(container: any, segment: string, value: unknown): void {
  if (Array.isArray(container)) {
    const index = segment === '-' ? container.length : isIndex(segment) ? Number(segment) : null;
    if (index === null) return;
    while (container.length < index) container.push(null);
    if (index === container.length) container.push(value);
    else container[index] = value;
    return;
  }
  setKey(container, segment, value);
}

function remove(container: any, segment: string): void {
  if (Array.isArray(container)) {
    if (isIndex(segment) && Number(segment) < container.length) container.splice(Number(segment), 1);
  } else if (isObject(container)) {
    delete container[segment];
  }
}

/**
 * Apply one `updateDataModel` the way the renderers do (`renderer-web/src/core/pointer.ts`). Missing
 * containers are created (a list when the next segment is a number), `-` and the next index append to a
 * list, and a `null` value deletes the field.
 */
export function setPointer(document: unknown, pointer: string, value: unknown): unknown {
  const parts = segments(pointer);
  if (parts === null) throw new AnswerCompileError(`the Widget's data update path ${pyRepr(pointer)} is not a JSON Pointer`);
  const del = value === null || value === undefined;
  if (!parts.length) return del ? {} : value;
  const root = clone(document, parts[0]);
  let cursor = root;
  for (const [index, segment] of parts.slice(0, -1).entries()) {
    const child = clone(read(cursor, segment), parts[index + 1]);
    assign(cursor, segment, child);
    cursor = child;
  }
  if (del) remove(cursor, parts[parts.length - 1]);
  else assign(cursor, parts[parts.length - 1], value);
  return root;
}

/** Python's `repr` of a string, for error messages. */
function pyRepr(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  const body = text.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t');
  return quote + (quote === "'" ? body.replaceAll("'", "\\'") : body) + quote;
}

/** Move component references under `w.`; data paths stay as they are. */
function move(value: unknown): any {
  if (isObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) {
      if (REFERENCE_KEYS.includes(name) && Array.isArray(item) && item.every((child) => typeof child === 'string')) {
        out[name] = item.map((child) => WIDGET_PREFIX + child);
      } else if (REFERENCE_KEYS.includes(name) && isObject(item) && typeof item.componentId === 'string') {
        out[name] = { ...item, componentId: WIDGET_PREFIX + item.componentId };
      } else {
        out[name] = name !== 'context' && name !== 'args' ? move(item) : item;
      }
    }
    return out;
  }
  if (Array.isArray(value)) return value.map(move);
  return value;
}
