// Turn a growing Markdown or LP-MDX answer into A2UI messages that replace blocks in place.
// Backed by the shared Rust WASM core.
import {
  compileWithLazyScripts,
  coreCrash,
  highlightCallback,
  mayHaveScript,
  validatePayloadCallback,
  wasmCore,
} from './_core.js';
import { checkMessages } from './checks.js';
import { Compiled, STACK, compiledFromCoreJson, type Json } from './markdown.js';
import {
  appendMathTypeset,
  dataWrites,
  serializeLpmdxOptions,
  type AnswerAction,
  type AnswerEntity,
  type AnswerSource,
} from './mdx.js';
import { CheckSession, type ScriptChecker } from './scripts.js';
import type { Typesetter } from './typeset.js';

export const ROOT_ID = 'root';
export const ANSWER_STATE_PATH = '/runtimeState/answerState';
export const MIN_INTERVAL_SECONDS = 0.05;

export type AnswerFormat = 'markdown' | 'lp-mdx';
export type Message = Record<string, any>;

export function rootComponent(children: string[]): Json {
  return {
    id: ROOT_ID, component: STACK, axis: 'vertical', gap: 'md', align: 'stretch', justify: 'start', wrap: false, children,
  };
}

export function holdUnclosedMarks(block: string): string {
  return wasmCore().holdUnclosedMarks(block);
}

export function openTail(text: string, options: { lpmdx?: boolean } = {}): string {
  return wasmCore().openTail(text, Boolean(options.lpmdx));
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

export async function compilePartial(text: string, options: CompilePartialOptions): Promise<Compiled> {
  const format = options.format ?? 'markdown';
  const optsJson = serializeLpmdxOptions({ ...options, deferTypeset: true });
  let raw: string;
  if (format === 'lp-mdx') {
    const session = mayHaveScript(text) ? new CheckSession(options.scripts) : undefined;
    raw = await compileWithLazyScripts(text, options.final, session, (scriptCb) =>
      wasmCore().compilePartial(
        text,
        format,
        optsJson,
        highlightCallback,
        null,
        scriptCb,
        validatePayloadCallback,
      ),
    );
  } else {
    raw = wasmCore().compilePartial(
      text,
      format,
      optsJson,
      highlightCallback,
      null,
      null,
      validatePayloadCallback,
    );
  }
  const compiled = compiledFromCoreJson(raw);
  if (
    format === 'lp-mdx'
    && text.includes('$')
    && (compiled.mathOverflow.length > 0 || raw.includes('"LPMath_Default"') || raw.includes('"math":'))
  ) {
    return appendMathTypeset(compiled, options.typesetter);
  }
  return compiled;
}

function canonicalKey(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = sortKeys((value as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return value;
}

export interface AnswerStreamOptions {
  clock?: () => number;
  minInterval?: number;
  transform?: (components: Json[]) => Json[];
  format?: AnswerFormat;
  actions?: readonly AnswerAction[] | null;
  data?: Json | null;
  sources?: readonly AnswerSource[] | null;
  entities?: readonly AnswerEntity[] | null;
  scripts?: ScriptChecker;
  typesetter?: Typesetter;
  exports?: readonly string[] | null;
}

export class AnswerStream {
  readonly surfaceId: string;
  readonly catalogId: string;
  readonly format: AnswerFormat;
  readonly actions: readonly AnswerAction[] | null;
  readonly data: Json | null;
  readonly exports: readonly string[] | null;
  readonly sources: readonly AnswerSource[] | null;
  readonly entities: readonly AnswerEntity[] | null;
  readonly scriptChecker?: ScriptChecker;
  readonly typesetter?: Typesetter;
  scripts: Map<string, Uint8Array> = new Map();
  text = '';
  readonly clock: () => number;
  readonly minInterval: number;
  readonly transform?: (components: Json[]) => Json[];
  private sent: Map<string, string> = new Map();
  private dataPaths: Set<string> = new Set();
  private lastEmit: number | null = null;
  private created = false;
  private wasmStream: InstanceType<ReturnType<typeof wasmCore>['AnswerStream']> | null = null;
  /** The options JSON the core last saw. `null` once nothing is set, because then it cannot change. */
  private coreOptionsJson: string | null = null;
  private hostFallback = false;
  /** Unpaired trailing UTF-16 high surrogate from the previous delta, waiting for its low half. */
  private pendingHighSurrogate = '';

  constructor(surfaceId: string, catalogId: string, options: AnswerStreamOptions = {}) {
    this.surfaceId = surfaceId;
    this.catalogId = catalogId;
    this.format = options.format ?? 'markdown';
    this.actions = options.actions ?? null;
    this.data = options.data ?? null;
    this.exports = options.exports ?? null;
    this.sources = options.sources ? [...options.sources] : null;
    this.entities = options.entities ? [...options.entities] : null;
    this.scriptChecker = options.scripts;
    this.typesetter = options.typesetter;
    this.clock = options.clock ?? (() => performance.now() / 1000);
    this.minInterval = options.minInterval ?? MIN_INTERVAL_SECONDS;
    this.transform = options.transform;
    if (this.transform) this.hostFallback = true;
  }

  private optionsJson(): string | null {
    if (
      !this.actions && !this.data && !this.exports && !this.sources && !this.entities
    ) {
      // Nothing a Host could change in place, so the core's copy stays right.
      return null;
    }
    return serializeLpmdxOptions({
      final: false,
      actions: this.actions,
      data: this.data,
      sources: this.sources,
      entities: this.entities,
      exports: this.exports,
      deferTypeset: true,
    });
  }

  /** Hand the core the options again when a Host changed them in place. */
  private syncOptions(ws: InstanceType<ReturnType<typeof wasmCore>['AnswerStream']>): void {
    const json = this.optionsJson();
    if (json === null || json === this.coreOptionsJson) return;
    try {
      ws.setOptionsJson(json);
    } catch (error) {
      this.recoverFromWasmError();
      throw coreCrash(error);
    }
    this.coreOptionsJson = json;
  }

  private prepareDelta(delta: string): { needPop: boolean; chunk: string } {
    if (!delta) return { needPop: false, chunk: '' };
    let needPop = false;
    let chunk = delta;
    if (this.pendingHighSurrogate) {
      const first = delta.charCodeAt(0);
      if (first >= 0xdc00 && first <= 0xdfff) {
        needPop = true;
        chunk = this.pendingHighSurrogate + delta;
      }
      this.pendingHighSurrogate = '';
    }
    const last = chunk.charCodeAt(chunk.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      this.pendingHighSurrogate = chunk[chunk.length - 1]!;
    }
    return { needPop, chunk };
  }

  private ensureWasmStream(): InstanceType<ReturnType<typeof wasmCore>['AnswerStream']> {
    if (!this.wasmStream) {
      const optsJson = serializeLpmdxOptions({
        final: false,
        actions: this.actions,
        data: this.data,
        sources: this.sources,
        entities: this.entities,
        exports: this.exports,
        deferTypeset: true,
      });
      const Core = wasmCore();
      try {
        this.wasmStream = new Core.AnswerStream(
          this.surfaceId,
          this.catalogId,
          this.minInterval,
          this.format,
          optsJson,
        );
      } catch (error) {
        // Switch to host fallback so subsequent calls keep `this.text` instead of creating
        // a blank core stream.
        this.hostFallback = true;
        throw coreCrash(error);
      }
      this.coreOptionsJson = this.optionsJson();
    }
    return this.wasmStream;
  }

  /** Release the Rust-side stream now; a stream never finished would otherwise wait for the
   *  runtime's finalizer (which some runtimes do not run). `feed`/`finish` are the normal path. */
  dispose(): void {
    const stream = this.wasmStream;
    this.wasmStream = null;
    this.pendingHighSurrogate = '';
    stream?.free();
  }

  /** Snapshot sent state from WASM into JS before freeing it on error so later calls keep
   *  `this.text` and `this.created` instead of starting over with a duplicate `createSurface`. */
  private recoverFromWasmError(): void {
    try {
      this.handoffFromWasm();
    } catch {
      this.dispose();
      this.hostFallback = true;
    }
  }

  private handoffFromWasm(): void {
    if (this.wasmStream) {
      try {
        const snap = JSON.parse(this.wasmStream.sentSnapshotJson()) as {
          created: boolean;
          lastEmit: number | null;
          sent: Record<string, unknown>;
          dataPaths: string[];
        };
        this.created = snap.created;
        this.lastEmit = snap.lastEmit;
        this.sent.clear();
        for (const [k, v] of Object.entries(snap.sent)) {
          this.sent.set(k, k.startsWith('/') ? canonicalKey(v) : JSON.stringify(v));
        }
        this.dataPaths = new Set(snap.dataPaths);
      } finally {
        this.dispose();
      }
    }
    this.hostFallback = true;
  }

  private create(): Message {
    const root = rootComponent([]);
    this.sent.set(ROOT_ID, this.transform ? canonicalKey(root) : JSON.stringify(root));
    this.created = true;
    return {
      version: 'v1.0',
      createSurface: {
        surfaceId: this.surfaceId,
        catalogId: this.catalogId,
        components: [root],
        dataModel: { runtimeState: { answerState: 'streaming' } },
      },
    };
  }

  async feed(delta: string): Promise<Message[]> {
    this.text += delta;
    let now: number | null = null;
    if (!this.hostFallback) {
      if (this.format === 'lp-mdx' && mayHaveScript(this.text)) {
        this.handoffFromWasm();
      } else {
        const ws = this.ensureWasmStream();
        this.syncOptions(ws);
        now = this.clock();
        const { needPop, chunk } = this.prepareDelta(delta);
        let raw: string | undefined;
        try {
          if (needPop) ws.popTrailingReplacement();
          raw = ws.feedUnlessMath(chunk, now, highlightCallback, null, validatePayloadCallback);
        } catch (error) {
          this.recoverFromWasmError();
          throw coreCrash(error);
        }
        if (raw !== undefined) {
          this.created = true;
          return checkMessages(JSON.parse(raw) as Message[]);
        }
        this.handoffFromWasm();
      }
    }
    const messages: Message[] = this.created ? [] : [this.create()];
    const tick = now ?? this.clock();
    if (this.lastEmit !== null && tick - this.lastEmit < this.minInterval) {
      return checkMessages(messages);
    }
    const update = await this.update(false);
    if (update.length) {
      this.lastEmit = tick;
      messages.push(...update);
    }
    return checkMessages(messages);
  }

  async finish(): Promise<Message[]> {
    if (!this.hostFallback) {
      if (this.format === 'lp-mdx' && mayHaveScript(this.text)) {
        this.handoffFromWasm();
      } else {
        const ws = this.ensureWasmStream();
        this.syncOptions(ws);
        let raw: string | undefined;
        try {
          raw = ws.finishUnlessMath(highlightCallback, null, validatePayloadCallback);
        } catch (error) {
          this.recoverFromWasmError();
          throw coreCrash(error);
        }
        if (raw !== undefined) {
          // Hand off sent state and free the WASM handle so a second finish() or a feed()
          // after finish() continues cleanly without emitting a duplicate createSurface.
          this.handoffFromWasm();
          return checkMessages(JSON.parse(raw) as Message[]);
        }
        this.handoffFromWasm();
      }
    }
    const messages: Message[] = this.created ? [] : [this.create()];
    messages.push(...(await this.update(true)));
    messages.push({
      version: 'v1.0',
      updateDataModel: { surfaceId: this.surfaceId, path: ANSWER_STATE_PATH, value: 'done' },
    });
    return checkMessages(messages);
  }

  private async update(final: boolean): Promise<Message[]> {
    const compiled = await compilePartial(this.text, {
      final, format: this.format, actions: this.actions, data: this.data, sources: this.sources,
      entities: this.entities, scripts: this.scriptChecker, typesetter: this.typesetter, exports: this.exports,
    });
    this.scripts = new Map(compiled.scripts);
    const messages: Message[] = [];
    const writes = dataWrites(compiled.data);
    for (const [path, entry] of writes) {
      const key = canonicalKey(entry);
      if (this.sent.get(path) !== key) {
        this.sent.set(path, key);
        messages.push({
          version: 'v1.0',
          updateDataModel: { surfaceId: this.surfaceId, path, value: structuredClone(entry) },
        });
      }
    }
    const current = new Set(writes.map(([path]) => path));
    const gone = [...this.dataPaths].filter((path) => !current.has(path)).sort();
    const deletes: string[] = [];
    for (let path of gone) {
      this.dataPaths.delete(path);
      this.sent.delete(path);
      while (true) {
        const slash = path.lastIndexOf('/');
        const parent = slash > 0 ? path.slice(0, slash) : '';
        if (!parent || [...current].some((other) => other.startsWith(`${parent}/`))) break;
        path = parent;
      }
      if (!deletes.some((other) => path === other || path.startsWith(`${other}/`))) {
        deletes.push(path);
      }
    }
    for (const path of deletes) {
      messages.push({
        version: 'v1.0',
        updateDataModel: { surfaceId: this.surfaceId, path, value: null },
      });
    }
    for (const path of current) this.dataPaths.add(path);

    let components: Json[] = [rootComponent([...compiled.top]), ...compiled.ordered()];
    if (this.transform) components = this.transform(components);
    const changed: Json[] = [];
    for (const component of components) {
      const key = this.transform ? canonicalKey(component) : JSON.stringify(component);
      if (this.sent.get(component.id) !== key) {
        this.sent.set(component.id, key);
        changed.push(component);
      }
    }
    if (changed.length) {
      changed.sort((a, b) => Number(a.id === ROOT_ID) - Number(b.id === ROOT_ID));
      messages.push({
        version: 'v1.0',
        updateComponents: { surfaceId: this.surfaceId, components: changed },
      });
    }
    return messages;
  }
}
