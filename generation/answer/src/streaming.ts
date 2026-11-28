// Turn a growing Markdown answer into A2UI messages that replace blocks in place.
// Ported from generation/src/littlepress_generation/answer/streaming.py.
//
// The answer is compiled again from the start each time, so what is shown always equals what the whole
// text so far compiles to. Every top-level block except the last is complete, because a newer block has
// begun after it. The last one is marked `streaming` until the stream ends, and so is every container on
// its path. Only components that changed since the last message are sent, so a finished block is never
// sent again.
//
// While a block is open, a mark the model has opened but not closed is held back: for `**¥800` the reader
// sees `¥800`, and the bold appears once `**` closes. If the block ends with the mark still open, the
// final compile shows it as written.

import { checkMessages } from './checks.js';
import {
  CODE_BLOCK, Compiled, MD, MDX, RICH_TEXT, STACK, TABLE, compileMarkdown, pyStrip, topLevelRanges, type Json,
} from './markdown.js';
import { compileLpmdx, dataWrites, type AnswerAction, type AnswerEntity, type AnswerSource } from './mdx.js';
import type { ScriptChecker } from './scripts.js';
import type { Typesetter } from './typeset.js';

export const ROOT_ID = 'root';
/**
 * Where the whole answer says whether it is still being written: "streaming" from createSurface until
 * the last message, then "done". While it is "streaming", a renderer treats a new bundle with the same
 * surfaceId as the same answer.
 */
export const ANSWER_STATE_PATH = '/runtimeState/answerState';
/** The shortest gap between two replacement messages, in seconds; one place, so every renderer sees the same rhythm. */
export const MIN_INTERVAL_SECONDS = 0.05;

export type AnswerFormat = 'markdown' | 'lp-mdx';
/** One A2UI message, in its JSON form. */
export type Message = Record<string, any>;

export function rootComponent(children: string[]): Json {
  return {
    id: ROOT_ID, component: STACK, axis: 'vertical', gap: 'md', align: 'stretch', justify: 'start', wrap: false, children,
  };
}

function countOf(text: string, marker: string): number {
  return text.split(marker).length - 1;
}

/**
 * Drop an opener that has not closed yet from the end of an open block's source.
 *
 * Marks do not cross lines in an answer often enough to matter, so only the last line is examined, after
 * its list or quote marker; that keeps a `* item` bullet from counting as an emphasis opener.
 */
export function holdUnclosedMarks(block: string): string {
  if (insideFence(block)) return block;
  const cut = block.lastIndexOf('\n');
  const head = cut < 0 ? '' : block.slice(0, cut);
  const newline = cut < 0 ? '' : '\n';
  const last = cut < 0 ? block : block.slice(cut + 1);
  const prefixMatch = /^(\s*(?:>\s*)*(?:[-*+]\s+|\p{Nd}+[.)]\s+)?(?:\[[ xX]\]\s+)?)/u.exec(last);
  const prefix = prefixMatch ? prefixMatch[1] : '';
  let line = last.slice(prefix.length);
  // An incomplete link: show its words, not the half-written target.
  line = line.replace(/\[([^\]]*)\]\([^)]*$/g, '$1');
  line = line.replace(/\[([^\]]*)$/g, '$1');
  for (const marker of ['**', '__', '~~']) {
    if (countOf(line, marker) % 2 === 1) {
      const index = line.lastIndexOf(marker);
      line = line.slice(0, index) + line.slice(index + marker.length);
    }
  }
  if ([...line.matchAll(/(?<!`)`(?!`)/g)].length % 2 === 1) {
    const index = line.lastIndexOf('`');
    line = line.slice(0, index) + line.slice(index + 1);
  }
  for (const marker of ['*', '_']) {
    const escaped = `[${marker}]`; // a class: `\_` is an invalid escape under the `u` flag
    const singles = [...line.matchAll(new RegExp(`(?<!${escaped})${escaped}(?!${escaped})`, 'g'))];
    if (singles.length % 2 === 1) {
      const openers = [...line.matchAll(new RegExp(`(?:^|(?<=\\s))${escaped}(?=[\\p{L}\\p{N}_])`, 'gu'))].map((m) => m.index);
      if (openers.length) {
        const index = openers[openers.length - 1];
        line = line.slice(0, index) + line.slice(index + 1);
      }
    }
  }
  return head + newline + prefix + line;
}

function insideFence(text: string): boolean {
  return [...text.matchAll(/(?<![^\n])\s{0,3}(```|~~~)/g)].length % 2 === 1;
}

/** The Markdown so far, with its last top-level block prepared to be shown while open. */
export function openTail(text: string, options: { lpmdx?: boolean } = {}): string {
  const lines = text.split('\n');
  const ranges = topLevelRanges(text, options.lpmdx ? MDX : MD);
  if (ranges.length) {
    const start = ranges[ranges.length - 1][0];
    const head = lines.slice(0, start).join('\n');
    let tailLines = lines.slice(start);
    // A table row is sent only once its line has ended: `| Plan A | 12` may still become 1200.
    if (tailLines.length > 1 && tailLines[tailLines.length - 1].trimStart().startsWith('|')
      && tailLines[0].trimStart().startsWith('|')) {
      tailLines = tailLines.slice(0, -1);
    }
    text = (head ? `${head}\n` : '') + holdUnclosedMarks(tailLines.join('\n'));
  }
  return text;
}

export interface CompilePartialOptions {
  final: boolean;
  format?: AnswerFormat;
  actions?: readonly AnswerAction[] | null;
  data?: Json | null;
  sources?: readonly AnswerSource[] | null;
  entities?: readonly AnswerEntity[] | null;
  scripts?: ScriptChecker;
  typesetter?: Typesetter;
  exports?: readonly string[] | null;
}

/**
 * Compile the answer so far; the last top-level block is open unless `final`.
 *
 * `format` is `markdown` or `lp-mdx`; `actions` are the Host actions an LP-MDX answer's buttons may name,
 * `data` the Host's JSON its images may come from, `scripts` the checker for its script blocks and
 * `typesetter` the one for its formulas (each the process default when omitted).
 */
export async function compilePartial(text: string, options: CompilePartialOptions): Promise<Compiled> {
  if ((options.format ?? 'markdown') === 'lp-mdx') {
    const compiled = await compileLpmdx(text, {
      final: options.final, actions: options.actions ?? [], data: options.data,
      sources: options.sources ?? [], entities: options.entities ?? [],
      openTail: (source) => openTail(source, { lpmdx: true }), scripts: options.scripts, typesetter: options.typesetter,
      exports: options.exports ?? [],
    });
    if (!options.final && compiled.top.length && compiled.openLast) {
      // The sources panel follows the answer; the block still growing is the one before it.
      const top = compiled.top;
      markStreaming(compiled, top[top.length - 1] === 'sources' && top.length >= 2 ? top[top.length - 2] : top[top.length - 1]);
    }
    return compiled;
  }
  if (options.final || !pyStrip(text)) return compileMarkdown(text);
  const compiled = compileMarkdown(openTail(text));
  if (compiled.top.length) markStreaming(compiled, compiled.top[compiled.top.length - 1]);
  return compiled;
}

/** Only these say `streaming`: their own links wait for it and a code block's tokens follow it. A list or
 * quote that is still growing only gains children, and nothing reads a flag there. */
const STREAMING_COMPONENTS: ReadonlySet<string> = new Set([RICH_TEXT, TABLE, CODE_BLOCK]);

/** Mark the open leaf block (text, table or code) at the end of the last block as streaming. */
function markStreaming(compiled: Compiled, blockId: string): void {
  let component = compiled.components.get(blockId);
  while (component !== undefined) {
    if (STREAMING_COMPONENTS.has(component.component)) component.streaming = true;
    if (component.component === CODE_BLOCK) delete component.tokens;
    const children = component.children;
    if (!Array.isArray(children) || !children.length) break;
    component = compiled.components.get(children[children.length - 1]);
  }
}

export interface AnswerStreamOptions {
  /** Seconds on a monotonic clock; replace it to drive `minInterval` in tests. */
  clock?: () => number;
  /** The shortest gap, in seconds, between two replacement messages. */
  minInterval?: number;
  transform?: (components: Json[]) => Json[];
  format?: AnswerFormat;
  actions?: readonly AnswerAction[] | null;
  data?: Json | null;
  sources?: readonly AnswerSource[] | null;
  entities?: readonly AnswerEntity[] | null;
  exports?: readonly string[] | null;
  scripts?: ScriptChecker;
  typesetter?: Typesetter;
}

const monotonicSeconds = (): number => performance.now() / 1000;

/** Feed Markdown as it arrives; get the A2UI messages to send. */
export class AnswerStream {
  readonly surfaceId: string;
  readonly catalogId: string;
  readonly format: AnswerFormat;
  readonly actions: readonly AnswerAction[] | null | undefined;
  readonly data: Json | null | undefined;
  readonly sources: readonly AnswerSource[] | null;
  readonly entities: readonly AnswerEntity[] | null;
  readonly exports: readonly string[] | null;
  readonly scriptChecker: ScriptChecker | undefined;
  readonly typesetter: Typesetter | undefined;
  /** The compiled programs of the script blocks drawn so far, by asset key: what the Host keeps with
   * the answer and serves to the renderer. */
  scripts: Map<string, Uint8Array> = new Map();
  text = '';
  readonly clock: () => number;
  readonly minInterval: number;
  readonly transform: ((components: Json[]) => Json[]) | undefined;
  private readonly sent = new Map<string, string>();
  /** The data-model paths written so far, so one no longer written can be removed. */
  private dataPaths = new Set<string>();
  private lastEmit: number | null = null;
  private created = false;

  constructor(surfaceId: string, catalogId: string, options: AnswerStreamOptions = {}) {
    this.surfaceId = surfaceId;
    this.catalogId = catalogId;
    this.format = options.format ?? 'markdown';
    this.actions = options.actions;
    this.data = options.data;
    this.sources = options.sources ? [...options.sources] : null;
    this.entities = options.entities ? [...options.entities] : null;
    this.exports = options.exports ?? null;
    this.scriptChecker = options.scripts;
    this.typesetter = options.typesetter;
    this.clock = options.clock ?? monotonicSeconds;
    this.minInterval = options.minInterval ?? MIN_INTERVAL_SECONDS;
    this.transform = options.transform;
  }

  private create(): Message {
    const root = rootComponent([]);
    this.sent.set(ROOT_ID, keyOf(root));
    this.created = true;
    return {
      version: 'v1.0',
      createSurface: {
        surfaceId: this.surfaceId, catalogId: this.catalogId, components: [root],
        dataModel: { runtimeState: { answerState: 'streaming' } },
      },
    };
  }

  /** Add `delta`; returns the messages to send now (none while the last send was under `minInterval` ago). */
  async feed(delta: string): Promise<Message[]> {
    this.text += delta;
    const messages = this.created ? [] : [this.create()];
    const now = this.clock();
    if (this.lastEmit !== null && now - this.lastEmit < this.minInterval) return messages;
    const update = await this.update(false);
    if (update.length) {
      this.lastEmit = now;
      messages.push(...update);
    }
    return messages;
  }

  /** The stream is over: the final replacement, then `answerState` is `done`. */
  async finish(): Promise<Message[]> {
    const messages = this.created ? [] : [this.create()];
    messages.push(...await this.update(true));
    messages.push({ version: 'v1.0', updateDataModel: { surfaceId: this.surfaceId, path: ANSWER_STATE_PATH, value: 'done' } });
    return messages;
  }

  private async update(final: boolean): Promise<Message[]> {
    const compiled = await compilePartial(this.text, {
      final, format: this.format, actions: this.actions, data: this.data, sources: this.sources,
      entities: this.entities, exports: this.exports, scripts: this.scriptChecker,
      typesetter: this.typesetter,
    });
    this.scripts = new Map(compiled.scripts);
    // What an LP-MDX component reads (an image address, its options, the Host's data) is written before
    // the component that reads it, and again only when it changes.
    const messages: Message[] = [];
    const writes = dataWrites(compiled.data);
    for (const [path, entry] of writes) {
      const key = keyOf(entry);
      if (this.sent.get(path) !== key) {
        this.sent.set(path, key);
        messages.push({ version: 'v1.0', updateDataModel: { surfaceId: this.surfaceId, path, value: structuredClone(entry) } });
      }
    }
    // A value written earlier that no component reads any more is removed (a null deletes), and with it
    // every parent left empty, so the model matches a one-shot compile.
    const current = new Set(writes.map(([path]) => path));
    const gone = [...this.dataPaths].filter((path) => !current.has(path)).sort();
    const deletes: string[] = [];
    for (let path of gone) {
      this.dataPaths.delete(path);
      this.sent.delete(path);
      for (;;) {
        const parent = path.slice(0, Math.max(path.lastIndexOf('/'), 0));
        if (!parent || [...current].some((other) => other.startsWith(`${parent}/`))) break;
        path = parent;
      }
      if (!deletes.some((other) => path === other || path.startsWith(`${other}/`))) deletes.push(path);
    }
    for (const path of deletes) {
      messages.push({ version: 'v1.0', updateDataModel: { surfaceId: this.surfaceId, path, value: null } });
    }
    for (const path of current) this.dataPaths.add(path);
    let components = [rootComponent([...compiled.top]), ...compiled.ordered()];
    if (this.transform) components = this.transform(components);
    const changed: Json[] = [];
    for (const component of components) {
      const key = keyOf(component);
      if (this.sent.get(component.id) !== key) {
        this.sent.set(component.id, key);
        changed.push(structuredClone(component));
      }
    }
    if (changed.length) {
      // Children before parents, so a renderer never meets a reference it cannot resolve yet.
      changed.sort((a, b) => Number(a.id === ROOT_ID) - Number(b.id === ROOT_ID));
      messages.push({ version: 'v1.0', updateComponents: { surfaceId: this.surfaceId, components: changed } });
    }
    checkMessages(messages);
    return messages;
  }
}

function keyOf(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]));
  }
  return value;
}
