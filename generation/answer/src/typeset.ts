// Typeset an LP-MDX answer's formulas into filled outlines the renderers draw.
// Ported from generation/src/littlepress_generation/answer/typeset.py.
//
// The Python module talks to a Node worker (`generation/typeset/scripts/worker.mjs`) over a line
// protocol. Here the same typesetter, `createTypesetter` from `generation/typeset/src/typeset.mjs`
// (RaTeX's KaTeX-compatible layout and fonts), runs in this process. The answer it gives is
// serialised to the JSON line the worker would write and checked by `parse` exactly as before:
// that is the trust boundary, and it is kept unchanged. Results are cached by `(tex, display)`;
// only a verdict is cached (drawn, refused, over a limit), an engine that could not load is asked
// again after `RESTART_DELAY_SECONDS`.
//
// A formula comes back as `{width, height, depth, paths}` in em; the outline of every glyph it
// names goes, once per answer, into the data model at `/answer/glyphs/<id>`, and `paths` points
// there with `glyphs: {"path": "/answer/glyphs"}`.
//
// Limits, in order: the TeX length and the count of formulas in an answer (here); the number of
// display items and the box (in the typesetter, before any outline is expanded); then, per answer,
// the bytes of geometry and of CJK outlines. Lengths and byte budgets count code points, as
// Python's `len(str)` does. A formula over any limit, one RaTeX refuses, and one that needs a
// construct RaTeX does not lay out like KaTeX (`\sqrt[n]`) keep their TeX source, with a
// diagnostic that names the reason by a code.
//
// Where the typesetter is: `LITTLEPRESS_MATH_TYPESET_DIR`, else the linked
// `@littlepress/generation-math-typeset` package, else `/app/generation/typeset` (the API image).
// `LITTLEPRESS_MATH_CJK_FONT` names the font CJK text in `\text{}` is drawn with (default
// `fonts/NotoSansCJKsc-Regular.otf` beside the package); without a font file such a formula keeps
// its TeX source.
//
// Limit: the engine is synchronous WebAssembly, so an in-process call cannot be preempted.
// `timeoutSeconds` is kept for API parity and is not enforced; the typesetter's own item, box and
// length limits are what bound a formula's cost, and `status: 'timeout'` is never produced here.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Compiled, type Json, MATH, MAX_SPAN_LENGTH, RICH_TEXT, TABLE, cpLength, cpSlice } from './markdown.js';

export const TYPESET_DIR_VARIABLE = 'LITTLEPRESS_MATH_TYPESET_DIR';
export const CJK_FONT_VARIABLE = 'LITTLEPRESS_MATH_CJK_FONT';
/** Where the API image puts the typesetter (server/api/Dockerfile). */
export const IMAGE_TYPESET_DIR = '/app/generation/typeset';
export const WORKER_SCRIPT = 'scripts/worker.mjs';
const MODULE_SCRIPT = 'src/typeset.mjs';
const DEFAULT_CJK_FONT = 'fonts/NotoSansCJKsc-Regular.otf';

/** Where the glyph outlines go in the data model, and the binding a formula reads them through. */
export const GLYPH_DATA_KEY = 'answer';
export const GLYPH_GROUP = 'glyphs';
export const GLYPHS_PATH = `/${GLYPH_DATA_KEY}/${GLYPH_GROUP}`;

/** The longest TeX typeset (the typesetter refuses longer, too). */
export const MAX_TEX_LENGTH = 1000;
/** The most formulas typeset in one answer; later ones keep their TeX. */
export const MAX_ANSWER_FORMULAS = 200;
/** The uncompressed geometry one answer may carry: every formula's `paths` plus the glyph outlines. */
export const MAX_ANSWER_GEOMETRY_BYTES = 224 * 1024;
/** The CJK outlines from `\text{}` one answer may carry (about 40 distinct characters). */
export const MAX_ANSWER_CJK_BYTES = 48 * 1024;
/** Kept for parity; an in-process call cannot be interrupted (see the header). */
export const TYPESET_TIMEOUT_SECONDS = 2.0;
export const START_TIMEOUT_SECONDS = 10.0;
/** After the engine failed to load, formulas keep their TeX this long before it is tried again. */
export const RESTART_DELAY_SECONDS = 5.0;
/** Cached results, and the bytes they may hold together. */
export const CACHE_ENTRIES = 4096;
export const CACHE_BYTES = 32 * 1024 * 1024;

export type Status = 'ok' | 'invalid' | 'limit' | 'unsupported' | 'timeout' | 'unavailable';
const STATUSES = new Set<string>(['ok', 'invalid', 'limit', 'unsupported', 'timeout', 'unavailable']);
const CODE = /^[A-Z][A-Z0-9_]{0,39}$/;
const GLYPH_ID = /^[A-Za-z0-9]+-[A-Za-z]+\.[0-9a-f]{1,6}$/;
const NUMBER = '-?[0-9]+(?:\\.[0-9]+)?';
const FILL = `f(?: [ML] ${NUMBER} ${NUMBER}| C(?: ${NUMBER}){6}| Z)+`;
const REFERENCE = `g [A-Za-z0-9]+-[A-Za-z]+\\.[0-9a-f]{1,6} ${NUMBER} ${NUMBER}(?: ${NUMBER})?`;
/** The `paths` of a formula and the outline of a glyph, as the catalog's patterns allow them. */
export const PATHS_PATTERN = new RegExp(`^(?:${FILL}|${REFERENCE})(?:\\|(?:${FILL}|${REFERENCE}))*$`);
export const OUTLINE_PATTERN = new RegExp(`^${FILL}$`);

/** What the typesetter made of one formula. Geometry is set only when `status` is `ok`; `code` says
 * why not (`PARSE_ERROR`, `ITEMS`, `INDEXED_ROOT` ...), never with the TeX. */
export interface Typeset {
  status: Status;
  code: string;
  width: number;
  height: number;
  depth: number;
  paths: string;
  glyphs: [string, string][];
}

/** A `Typeset` that is not drawn. */
export function refused(status: Status, code = ''): Typeset {
  return { status, code, width: 0, height: 0, depth: 0, paths: '', glyphs: [] };
}

/** Bytes the result adds to an answer: its paths plus each glyph's name and outline. */
export function typesetSize(result: Typeset): number {
  let size = cpLength(result.paths);
  for (const [name, outline] of result.glyphs) size += cpLength(name) + cpLength(outline);
  return size;
}

/** Anything that can typeset one formula. */
export interface Typesetter {
  typeset(tex: string, display: boolean): Promise<Typeset>;
}

/** The in-process engine: what the worker calls per request line. */
export interface Engine {
  typeset(tex: string, display: boolean): unknown;
}

export interface MathTypesetterOptions {
  /** Loads the engine; a rejection means it could not start. */
  engine: () => Promise<Engine>;
  timeoutSeconds?: number;
  startTimeoutSeconds?: number;
  restartDelaySeconds?: number;
  cacheEntries?: number;
  cacheBytes?: number;
}

/** Asks the engine for each formula and caches each verdict by `(tex, display)`. */
export class MathTypesetter implements Typesetter {
  readonly timeoutSeconds: number;
  readonly startTimeoutSeconds: number;
  readonly restartDelaySeconds: number;
  readonly cacheEntries: number;
  readonly cacheBytes: number;
  /** How many times the engine was loaded, and formulas asked of it (tests read them). */
  starts = 0;
  requests = 0;
  private readonly load: () => Promise<Engine>;
  private readonly cache = new Map<string, Typeset>();
  private cachedBytes = 0;
  private engine: Engine | undefined;
  private starting: Promise<Engine | undefined> | undefined;
  private failedAt: number | undefined;
  private nextId = 0;

  constructor(options: MathTypesetterOptions) {
    this.load = options.engine;
    this.timeoutSeconds = options.timeoutSeconds ?? TYPESET_TIMEOUT_SECONDS;
    this.startTimeoutSeconds = options.startTimeoutSeconds ?? START_TIMEOUT_SECONDS;
    this.restartDelaySeconds = options.restartDelaySeconds ?? RESTART_DELAY_SECONDS;
    this.cacheEntries = options.cacheEntries ?? CACHE_ENTRIES;
    this.cacheBytes = options.cacheBytes ?? CACHE_BYTES;
  }

  async typeset(tex: string, display: boolean): Promise<Typeset> {
    const key = `${display ? 1 : 0}${tex}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    if (cpLength(tex) > MAX_TEX_LENGTH) return refused('limit', 'TEX_LENGTH');
    const result = await this.ask(tex, display);
    if (result.status !== 'unavailable') this.remember(key, tex, result);
    return result;
  }

  close(): void {
    this.engine = undefined;
  }

  private remember(key: string, tex: string, result: Typeset): void {
    const size = typesetSize(result) + cpLength(tex);
    if (this.cache.has(key) || size > this.cacheBytes) return;
    this.cache.set(key, result);
    this.cachedBytes += size;
    while (this.cache.size > this.cacheEntries || this.cachedBytes > this.cacheBytes) {
      const [droppedKey, dropped] = this.cache.entries().next().value as [string, Typeset];
      this.cache.delete(droppedKey);
      this.cachedBytes -= typesetSize(dropped) + cpLength(droppedKey.slice(1));
    }
  }

  private async ask(tex: string, display: boolean): Promise<Typeset> {
    const engine = await this.running();
    if (engine === undefined) return refused('unavailable', 'NOT_STARTED');
    this.nextId += 1;
    const request = this.nextId;
    this.requests += 1;
    let line: string;
    try {
      // The worker answers `{id, ...result}` and, for a result marked `fatal`, exits so the next
      // request gets a fresh engine; here the engine is dropped and loaded again.
      let result: unknown;
      try {
        result = engine.typeset(tex, display === true);
      } catch {
        result = { status: 'invalid', code: 'ENGINE_ERROR', fatal: true };
      }
      const { fatal, ...answer } = (result ?? {}) as Record<string, unknown>;
      if (fatal) this.engine = undefined;
      line = JSON.stringify({ id: request, ...answer });
    } catch {
      this.engine = undefined;
      return refused('invalid', 'CRASHED');
    }
    return parse(line, request);
  }

  private async running(): Promise<Engine | undefined> {
    if (this.engine !== undefined) return this.engine;
    if (this.starting === undefined) {
      if (this.failedAt !== undefined && Date.now() - this.failedAt < this.restartDelaySeconds * 1000) return undefined;
      this.starts += 1;
      this.starting = this.load().then(
        (engine) => {
          this.failedAt = undefined;
          this.engine = engine;
          return engine;
        },
        () => {
          this.failedAt = Date.now();
          return undefined;
        },
      ).finally(() => {
        this.starting = undefined;
      });
    }
    return this.starting;
  }
}

/** The engine's answer, checked as untrusted: anything malformed is not drawn. */
export function parse(line: string, request: number): Typeset {
  let answer: unknown;
  try {
    answer = JSON.parse(line);
  } catch {
    answer = undefined;
  }
  const record = answer as Record<string, unknown>;
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer) || record.id !== request
    || typeof record.status !== 'string' || !STATUSES.has(record.status)) return refused('unavailable', 'BAD_ANSWER');
  const status = record.status as Status;
  const code = typeof record.code === 'string' && CODE.test(record.code) ? record.code : '';
  if (status !== 'ok') return refused(status, code);
  const box = [record.width, record.height, record.depth];
  const { paths, glyphs } = record;
  const isGlyphs = typeof glyphs === 'object' && glyphs !== null && !Array.isArray(glyphs);
  if (!box.every((value) => typeof value === 'number' && Number.isFinite(value))
    || typeof paths !== 'string' || !PATHS_PATTERN.test(paths) || !isGlyphs
    || !Object.entries(glyphs as Record<string, unknown>).every(([name, outline]) => GLYPH_ID.test(name)
      && typeof outline === 'string' && OUTLINE_PATTERN.test(outline))) return refused('unavailable', 'BAD_ANSWER');
  const entries = Object.entries(glyphs as Record<string, string>);
  const named = new Set(paths.split('|').filter((element) => element.startsWith('g ')).map((element) => element.split(' ')[1]));
  if (named.size !== entries.length || !entries.every(([name]) => named.has(name))) return refused('unavailable', 'BAD_ANSWER');
  return { status: 'ok', code: '', width: box[0] as number, height: box[1] as number, depth: box[2] as number, paths, glyphs: entries };
}

/** The directory of the typesetter package, or `undefined` when none is installed. */
export function configuredTypesetDir(): string | undefined {
  const configured = (process.env[TYPESET_DIR_VARIABLE] ?? '').trim();
  const candidates = [configured];
  if (!configured) {
    try {
      candidates.push(path.dirname(fileURLToPath(import.meta.resolve('@littlepress/generation-math-typeset/package.json'))));
    } catch {
      // not linked
    }
    candidates.push(IMAGE_TYPESET_DIR);
  }
  return candidates.find((dir) => dir && existsSync(path.join(dir, WORKER_SCRIPT)));
}

const typesetters = new Map<string, MathTypesetter>();

/** The typesetter this process uses unless a caller passes its own; one per configuration. */
export function defaultTypesetter(): MathTypesetter {
  const directory = configuredTypesetDir();
  if (directory === undefined) return MISSING;
  const cjkFont = (process.env[CJK_FONT_VARIABLE] ?? '').trim() || path.join(directory, DEFAULT_CJK_FONT);
  const key = `${directory}\0${cjkFont}`;
  let typesetter = typesetters.get(key);
  if (typesetter === undefined) {
    if (typesetters.size >= 4) typesetters.delete(typesetters.keys().next().value as string);
    typesetter = new MathTypesetter({ engine: () => loadEngine(directory, cjkFont) });
    typesetters.set(key, typesetter);
  }
  return typesetter;
}

/** Load `createTypesetter` from the package at `directory`: the function the worker calls. */
export async function loadEngine(directory: string, cjkFont: string): Promise<Engine> {
  const module = await import(pathToFileURL(path.join(directory, MODULE_SCRIPT)).href);
  const typesetter = await module.createTypesetter({ cjkFont });
  return { typeset: (tex: string, display: boolean) => typesetter.typeset(tex, display === true) };
}

/** No typesetter installed: every formula keeps its TeX, without loading anything. */
class MissingTypesetter extends MathTypesetter {
  constructor() {
    super({ engine: async () => { throw new Error('not installed'); } });
  }

  override async typeset(): Promise<Typeset> {
    return refused('unavailable', 'NOT_INSTALLED');
  }
}

const MISSING = new MissingTypesetter();

// ---------------------------------------------------------------------------------------------
// One answer.

/** Why the `ordinal`-th formula of the answer keeps its TeX source. */
export interface MathNote {
  code: string;
  ordinal: number;
  display: boolean;
  detail: string;
}

const NOTE_CODES: Record<string, string> = {
  invalid: 'math_invalid', limit: 'math_limit', unsupported: 'math_unsupported',
  timeout: 'math_timeout', unavailable: 'math_unavailable',
};
export const MATH_REASONS: Record<string, string> = {
  math_invalid: 'is TeX the typesetter refuses; its source is shown instead',
  math_limit: 'is over a typesetting limit; its source is shown instead',
  math_unsupported: 'uses a construct the typesetter does not draw like KaTeX yet; its source is shown instead',
  math_timeout: 'was not typeset in time; its source is shown instead',
  math_unavailable: 'could not be typeset because the typesetter is not available; its source is shown instead',
};

export function mathDiagnostic(note: MathNote): Record<string, string> {
  const kind = note.display ? 'block' : 'inline';
  const detail = note.detail ? ` (${note.detail})` : '';
  return { code: note.code, path: '/answer', message: `formula ${note.ordinal} (${kind}) ${MATH_REASONS[note.code]}${detail}` };
}

/** Per-answer limits; the defaults are the module constants (tests lower them). */
export interface AnswerLimits {
  maxAnswerFormulas: number;
  maxAnswerGeometryBytes: number;
  maxAnswerCjkBytes: number;
}

type Decide = (tex: string, display: boolean, block: boolean) => Promise<Json | undefined>;

/** Typeset every formula of a compiled LP-MDX answer, in document order, within the answer's
 * limits; put the glyph outlines into `compiled.data` and return why any formula was not drawn.
 *
 * Block formulas are its `LPMath_Default` components, inline ones the spans whose `math` is still
 * `{tex, display}`. One that is drawn gains `geometry` (an inline one becomes `math`:
 * `{tex, geometry}`); one that is not keeps its TeX source, as a Markdown answer shows it. */
export async function typesetFormulas(
  compiled: Compiled, typesetter: Typesetter, limits: Partial<AnswerLimits> = {},
): Promise<MathNote[]> {
  const maxFormulas = limits.maxAnswerFormulas ?? MAX_ANSWER_FORMULAS;
  const maxGeometry = limits.maxAnswerGeometryBytes ?? MAX_ANSWER_GEOMETRY_BYTES;
  const maxCjk = limits.maxAnswerCjkBytes ?? MAX_ANSWER_CJK_BYTES;
  const glyphs: Record<string, string> = {};
  let spent = 0;
  let cjkSpent = 0;
  const notes: MathNote[] = [];
  let ordinal = 0;

  const decide: Decide = async (tex, display, block) => {
    ordinal += 1;
    let result: Typeset;
    if (cpLength(tex) > MAX_TEX_LENGTH) result = refused('limit', 'TEX_LENGTH');
    else if (ordinal > maxFormulas) result = refused('limit', 'ANSWER_FORMULAS');
    else result = await typesetter.typeset(tex, display);
    if (result.status === 'ok') {
      const added = result.glyphs.filter(([name]) => !Object.hasOwn(glyphs, name));
      let cost = cpLength(result.paths);
      let cjkCost = 0;
      for (const [name, outline] of added) {
        cost += cpLength(name) + cpLength(outline);
        if (name.startsWith('CJK-')) cjkCost += cpLength(outline);
      }
      if (spent + cost > maxGeometry) {
        result = refused('limit', 'ANSWER_BYTES');
      } else if (cjkSpent + cjkCost > maxCjk) {
        result = refused('limit', 'CJK_BYTES');
      } else {
        spent += cost;
        cjkSpent += cjkCost;
        for (const [name, outline] of added) glyphs[name] = outline;
        const geometry: Json = { width: result.width, height: result.height, depth: result.depth, paths: result.paths };
        if (result.glyphs.length > 0) geometry.glyphs = { path: GLYPHS_PATH };
        return geometry;
      }
    }
    notes.push({ code: NOTE_CODES[result.status], ordinal, display: block, detail: result.code });
    return undefined;
  };

  for (const component of compiled.components.values()) {
    const kind = component.component;
    if (compiled.mathOverflow.includes(component)) {
      // A block formula too long even for LPMath_Default's `tex` is already its source, as
      // code; it counts and is reported like any formula over the length limit.
      ordinal += 1;
      notes.push({ code: 'math_limit', ordinal, display: true, detail: 'TEX_LENGTH' });
    } else if (kind === MATH) {
      const geometry = await decide(String(component.tex), true, true);
      if (geometry !== undefined) component.geometry = geometry;
    } else if (kind === RICH_TEXT) {
      component.content = await typesetSpans(component.content, decide);
    } else if (kind === TABLE) {
      for (const section of ['header', 'rows']) {
        for (const row of component[section] ?? []) {
          for (const cell of row) cell.content = await typesetSpans(cell.content, decide);
        }
      }
    }
  }
  if (Object.keys(glyphs).length > 0) {
    compiled.data[GLYPH_DATA_KEY] ??= {};
    compiled.data[GLYPH_DATA_KEY][GLYPH_GROUP] = glyphs;
  }
  return notes;
}

function withoutText(span: Json): Json {
  const { text: _text, ...rest } = span;
  return rest;
}

/** Structural equality of JSON values; object key order does not matter (Python `==`). */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.keys(a);
  if (left.length !== Object.keys(b).length) return false;
  return left.every((key) => Object.hasOwn(b, key) && same((a as Json)[key], (b as Json)[key]));
}

async function typesetSpans(spans: Json[], decide: Decide): Promise<Json[]> {
  const out: Json[] = [];
  for (let span of spans) {
    const pending = span.math;
    if (typeof pending === 'object' && pending !== null && !Array.isArray(pending) && 'display' in pending) {
      const tex = String(pending.tex);
      const geometry = await decide(tex, Boolean(pending.display), false);
      if (geometry !== undefined) {
        out.push({ ...span, math: { tex, geometry } });
        continue;
      }
      // Not drawn: the source as written, joined to the text beside it as Markdown would,
      // in spans no longer than one may be.
      const { math: _math, ...plain } = span;
      span = plain;
      let text: string = span.text;
      while (text.length > MAX_SPAN_LENGTH && cpLength(text) > MAX_SPAN_LENGTH) {
        out.push({ ...span, text: cpSlice(text, 0, MAX_SPAN_LENGTH) });
        text = cpSlice(text, MAX_SPAN_LENGTH);
      }
      span = { ...span, text };
    }
    const previous = out.length > 0 ? out[out.length - 1] : undefined;
    if (previous !== undefined && !('math' in previous) && !('math' in span)
      && same(withoutText(previous), withoutText(span))
      && cpLength(previous.text) + cpLength(span.text) <= MAX_SPAN_LENGTH) {
      out[out.length - 1] = { ...previous, text: previous.text + span.text };
    } else {
      out.push(span);
    }
  }
  return out;
}
