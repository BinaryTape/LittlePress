// Compile a Markdown answer into the whole-answer components.
//
// The renderers never parse Markdown: this module is the one place that reads it, so Web, Compose and
// SwiftUI draw the same tree. Raw HTML is not interpreted (it stays literal text), and a link is kept only
// for `http`, `https` and `mailto` targets; any other link keeps its words and loses the tap.
//
// Ids follow the order blocks appear: top-level blocks are `b1`, `b2` ...; a child takes its parent's id, a
// kind letter and a count, for example `b3.i1.p1` for the first paragraph in the first item of list `b3`.
// Text appended later never renumbers what came before it, which is what lets a stream replace one block in
// place.
//
// Lengths and slices count Unicode code points, as the Python compiler does, never UTF-16 units.
import MarkdownIt from 'markdown-it';
import { dollarmathPlugin } from 'markdown-it-dollarmath';

import { codeTokens } from './highlight.js';
import { imageReference, linkReference } from './host_values.js';

// markdown-it-dollarmath 0.5.0 imports `markdown-it/lib/common/utils.js`, which markdown-it 14 ships as
// `utils.mjs`; patches/markdown-it-dollarmath@0.5.0.patch fixes that one import path.

import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs';
import type Token from 'markdown-it/lib/token.mjs';
export type { Token };
export type Json = Record<string, any>;

export const RICH_TEXT = 'LPRichText_Default';
export const LIST = 'LPList_Default';
export const LIST_ITEM = 'LPListItem_Default';
export const TABLE = 'LPTable_Default';
export const CODE_BLOCK = 'LPCodeBlock_Default';
export const BLOCKQUOTE = 'LPBlockquote_Default';
export const MATH = 'LPMath_Default';
export const DIVIDER = 'LPDivider_Default';
export const STACK = 'LPStack_Default';
export const IMAGE = 'LPImage_Default';

/** Components this compiler emits; the Atlas Chat Answer browse scope lists the same set. */
export const ANSWER_COMPONENTS: ReadonlySet<string> = new Set([
  RICH_TEXT, LIST, LIST_ITEM, TABLE, CODE_BLOCK, BLOCKQUOTE, MATH, DIVIDER, STACK, IMAGE,
]);

export const MAX_TABLE_COLUMNS = 16;
export const MAX_TABLE_ROWS = 200;
export const MAX_CODE_LENGTH = 20000;
export const MAX_MATH_LENGTH = 2000;
export const MAX_SPAN_LENGTH = 4000;
export const MAX_SPANS = 400;
export const MAX_CELL_SPANS = 200;
const LANGUAGE = /^[A-Za-z0-9_+#.-]{1,32}$/;
const TASK = /^\[([ xX])\][ \t]+/;
const ALIGN: Record<string, string> = { left: 'start', center: 'center', right: 'end' };
const MARK_TOKENS: Record<string, string> = { strong: 'bold', em: 'italic', s: 'strikethrough' };

// Python `str` helpers: code point lengths and slices, `strip()` and `splitlines()`.
/** Number of code points in `text`. */
export function cpLength(text: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
    }
    count += 1;
  }
  return count;
}

/** `text[start:end]` by code points. */
export function cpSlice(text: string, start: number, end?: number): string {
  return Array.from(text).slice(start, end).join('');
}

const PY_SPACE = '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const PY_STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, 'g');

/** Python `str.strip()`. */
export function pyStrip(text: string): string {
  return text.replace(PY_STRIP, '');
}

/** Python `str.splitlines(keepends=True)`. */
export function splitLinesKeepEnds(text: string): string[] {
  return text.match(/[^\n\r\v\f\x1c-\x1e\x85\u2028\u2029]*(?:\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029])|[^\n\r\v\f\x1c-\x1e\x85\u2028\u2029]+/g) ?? [];
}

// Punctuation (Unicode category P*) whose East Asian Width is W or F, as Python's `unicodedata` (Unicode
// 15.1) reports it, plus marks that are ambiguous in Unicode but commonly used as Chinese punctuation.
const CJK_PUNCTUATION = new RegExp(
  '^[\u201C\u201D\u2018\u2019\u2014\u2026'
  + '\u{2329}-\u{232A}\u{3001}-\u{3003}\u{3008}-\u{3011}\u{3014}-\u{301F}\u{3030}\u{303D}\u{30A0}\u{30FB}'
  + '\u{FE10}-\u{FE19}\u{FE30}-\u{FE52}\u{FE54}-\u{FE61}\u{FE63}\u{FE68}\u{FE6A}-\u{FE6B}\u{FF01}-\u{FF03}'
  + '\u{FF05}-\u{FF0A}\u{FF0C}-\u{FF0F}\u{FF1A}-\u{FF1B}\u{FF1F}-\u{FF20}\u{FF3B}-\u{FF3D}\u{FF3F}\u{FF5B}'
  + '\u{FF5D}\u{FF5F}-\u{FF60}\u{16FE2}]$',
  'u',
);

type InlineRule = (state: StateInline, silent: boolean) => boolean;

/** The code point that ends just before UTF-16 index `end` (Python indexes code points). */
function codePointBefore(text: string, end: number): string {
  const low = text.charCodeAt(end - 1);
  if (low >= 0xdc00 && low <= 0xdfff && end >= 2) {
    const high = text.charCodeAt(end - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(end - 2, end);
  }
  return text[end - 1];
}

/** Allow CJK punctuation inside asterisks and double tildes. */
function withCjkBoundaries(tokenize: InlineRule): InlineRule {
  return (state, silent) => {
    const start = state.pos;
    const marker = state.src[start];
    if (silent || (marker !== '*' && marker !== '~')) return tokenize(state, silent);
    const firstDelimiter = state.delimiters.length;
    if (!tokenize(state, silent)) return false;
    const end = state.pos;
    if (start === 0 || end >= state.posMax || state.delimiters.length === firstDelimiter) return true;

    // The upstream rule creates the delimiter run. Adjust only its two boundaries so the normal pairing and
    // precedence rules still apply.
    const opens = CJK_PUNCTUATION.test(String.fromCodePoint(state.src.codePointAt(end)!));
    const closes = CJK_PUNCTUATION.test(codePointBefore(state.src, start));
    if (opens || closes) {
      for (const delimiter of state.delimiters.slice(firstDelimiter)) {
        delimiter.open ||= opens;
        delimiter.close ||= closes;
      }
    }
    return true;
  };
}

function wrapInlineRule(md: MarkdownIt, name: string): void {
  const rules = (md.inline.ruler as unknown as { __rules__: { name: string; fn: InlineRule }[] }).__rules__;
  const rule = rules.find((candidate) => candidate.name === name);
  if (!rule) throw new Error(`markdown-it has no inline rule ${name}`);
  md.inline.ruler.at(name, withCjkBoundaries(rule.fn));
}

function parser(lpmdx = false): MarkdownIt {
  // CommonMark plus GFM tables and strikethrough; `html` stays off so raw HTML is text.
  const md = new MarkdownIt('commonmark', { html: false, linkify: false, typographer: false });
  md.enable(['table', 'strikethrough']);
  wrapInlineRule(md, 'emphasis');
  wrapInlineRule(md, 'strikethrough');
  if (lpmdx) {
    // LP-MDX typesets inline formulas, so `$` follows Pandoc: no space inside the dollars and no digit after
    // the closing one (`$5 and $10` stays text), and `$$...$$` in a sentence is one display formula rather
    // than an inline one between two stray dollars.
    md.use(dollarmathPlugin, { allow_space: false, allow_digits: false, double_inline: true });
  } else {
    md.use(dollarmathPlugin, { allow_space: true, allow_digits: true, double_inline: false });
  }
  // Parse every link target as a link so its words are kept; `inlineSpans` decides which targets may be
  // tapped. markdown-it would otherwise leave `[words](file:...)` as source.
  md.validateLink = () => true;
  return md;
}

export const MD = parser();

function lpmdxParser(): MarkdownIt {
  // LP-MDX nests Markdown inside indented component tags, so (as in MDX) four leading spaces never start a
  // code block; fenced code is the only code block.
  const md = parser(true);
  md.disable('code');
  return md;
}

export const MDX = lpmdxParser();

/**
 * An LP-MDX inline tag stands in the Markdown source as SENTINEL_OPEN, its index, SENTINEL_CLOSE. The two
 * characters are private-use code points markdown-it treats as plain text.
 */
export const SENTINEL_OPEN = '\ue000';
export const SENTINEL_CLOSE = '\ue001';
const SENTINEL = /\ue000([0-9]+)\ue001/g;

/**
 * What one LP-MDX inline tag does to the text after it. `action` is `mark+` / `mark-` (`value` names the
 * mark) or `link+` / `link-` (`value` is a tappable URL, or null for a link that keeps its words only).
 * `source` is the tag as written, put back wherever Markdown shows text literally.
 */
export interface InlineTag {
  readonly action: string;
  readonly value: string | null;
  readonly source: string;
}

/**
 * The blocks of one answer: top-level ids in order and every component by id. `data` holds what LP-MDX
 * components read from the data model; `diagnostics` the LP-MDX notes for the Host; `openLast` says whether the
 * last top-level block may still grow while streaming. Markdown answers leave them empty.
 */
export class Compiled {
  top: string[] = [];
  components: Map<string, Json> = new Map();
  data: Json = {};
  diagnostics: Record<string, string>[] = [];
  openLast = true;
  /** LP-MDX script blocks' compiled programs by asset key, for the blocks drawn. */
  scripts: Map<string, Uint8Array> = new Map();
  /** LP-MDX block formulas too long for `LPMath_Default`, shown as code: the first code block of each. */
  mathOverflow: Json[] = [];

  ordered(): Json[] {
    return [...this.components.values()];
  }
}

/** Compile a whole Markdown answer. Every block is complete. */
export function compileMarkdown(text: string): Compiled {
  const tokens = MD.parse(text, {});
  const compiled = new Compiled();
  new Builder(compiled).blocks(tokens, 0, tokens.length, null);
  return compiled;
}

/** Line ranges `[start, end)` of the top-level blocks, in order (for streaming). */
export function topLevelRanges(text: string, parserInstance: MarkdownIt = MD): [number, number][] {
  // Only the block pass (the core `normalize` and `block` rules): inline parsing, about half of
  // a full parse, never changes a block's lines.
  const tokens: Token[] = [];
  parserInstance.block.parse(text.replace(/\r\n?/g, '\n').replace(/\0/g, '\uFFFD'), parserInstance, {}, tokens);
  const ranges: [number, number][] = [];
  for (const token of tokens) {
    if (token.level === 0 && token.map !== null && (token.nesting === 0 || token.nesting === 1)) {
      ranges.push([token.map[0], token.map[1]]);
    }
  }
  return ranges;
}

export class Builder {
  out: Compiled;
  counts: Map<string, number> = new Map();
  /** LP-MDX inline tags by sentinel index; empty for a Markdown answer. */
  tags: readonly InlineTag[];
  /** LP-MDX: inline formulas become spans for the typesetter (`typeset`), not text. */
  math: boolean;

  constructor(out: Compiled, tags: readonly InlineTag[] = [], options: { math?: boolean } = {}) {
    this.out = out;
    this.tags = tags;
    this.math = options.math ?? false;
  }

  /** Text with every inline-tag sentinel turned back into the tag as written. */
  restore(text: string): string {
    if (this.tags.length === 0 || !text.includes(SENTINEL_OPEN)) return text;
    return text.replace(SENTINEL, (...match) => tagAt(this.tags, match[1] as string).source);
  }

  spans(children: Token[]): Json[] {
    return inlineSpans(children, this.tags, { math: this.math });
  }

  _id(parent: string | null, kind: string): string {
    // Top-level blocks share one count (b1, b2 ...); children count per kind (p1, l1 ...).
    const key = parent === null ? '/' : `${parent}/${kind}`;
    const number = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, number);
    return parent === null ? `b${number}` : `${parent}.${kind}${number}`;
  }

  _add(parent: string | null, component: Json): string {
    this.out.components.set(component.id, component);
    if (parent === null) this.out.top.push(component.id);
    return String(component.id);
  }

  // The kind letters keep sibling ids readable: p paragraph, h heading, l list, i item, t table, c code,
  // q quote, m math, d divider.
  blocks(tokens: Token[], start: number, end: number, parent: string | null): string[] {
    const ids: string[] = [];
    let index = start;
    while (index < end) {
      const token = tokens[index];
      const kind = token.type;
      if (kind === 'paragraph_open') {
        const children = tokens[index + 1].children ?? [];
        if (children.length === 1 && children[0].type === 'image') {
          const image = children[0];
          const source = imageReference(this.restore(String(image.attrGet('src') || '')));
          if (source !== null) {
            ids.push(this._add(parent, {
              id: this._id(parent, 'v'), component: IMAGE, source,
              alt: plainOf(this.spans(image.children ?? [])), ratio: 'wide',
            }));
            index = closeIndex(tokens, index) + 1;
            continue;
          }
        }
        const content = this.spans(children);
        // A paragraph with more spans than one component holds continues as the next paragraph.
        for (let begin = 0; begin < content.length; begin += MAX_SPANS) {
          const blockId = this._id(parent, 'p');
          ids.push(this._add(parent, {
            id: blockId, component: RICH_TEXT, role: 'body', content: content.slice(begin, begin + MAX_SPANS),
          }));
        }
        index = closeIndex(tokens, index) + 1;
      } else if (kind === 'heading_open') {
        const level = parseInt(token.tag[1], 10);
        const content = this.spans(tokens[index + 1].children ?? []);
        if (content.length > 0) {
          const blockId = this._id(parent, 'h');
          const role = level === 1 ? 'title' : 'heading';
          ids.push(this._add(parent, { id: blockId, component: RICH_TEXT, role, content, headingLevel: level }));
        }
        index = closeIndex(tokens, index) + 1;
      } else if (kind === 'bullet_list_open' || kind === 'ordered_list_open') {
        const close = closeIndex(tokens, index);
        ids.push(this._list(tokens, index, close, parent));
        index = close + 1;
      } else if (kind === 'blockquote_open') {
        const close = closeIndex(tokens, index);
        const blockId = this._id(parent, 'q');
        const component: Json = { id: blockId, component: BLOCKQUOTE, children: [] };
        this._add(parent, component);
        component.children = this.blocks(tokens, index + 1, close, blockId);
        if (component.children.length === 0) this._drop(parent, blockId);
        else ids.push(blockId);
        index = close + 1;
      } else if (kind === 'fence' || kind === 'code_block') {
        if (pyStrip(token.content)) {
          const language = kind === 'fence' ? pyStrip(token.info ?? '').split(' ')[0] : '';
          const code = this.restore(token.content);
          ids.push(...this._code(parent, code, language && LANGUAGE.test(language) ? language : null));
        }
        index += 1;
      } else if (kind === 'math_block') {
        const tex = pyStrip(this.restore(token.content));
        if (tex && cpLength(tex) <= MAX_MATH_LENGTH) {
          const blockId = this._id(parent, 'm');
          ids.push(this._add(parent, { id: blockId, component: MATH, tex }));
        } else if (tex) {
          // Too long to typeset as one formula: show every character of its source.
          const shown = this._code(parent, `${tex}\n`, 'latex');
          // LP-MDX reports it like any formula over a limit (typesetFormulas).
          if (this.math) this.out.mathOverflow.push(this.out.components.get(shown[0]) as Json);
          ids.push(...shown);
        }
        index += 1;
      } else if (kind === 'hr') {
        const blockId = this._id(parent, 'd');
        ids.push(this._add(parent, { id: blockId, component: DIVIDER, emphasis: 'normal' }));
        index += 1;
      } else if (kind === 'table_open') {
        const close = closeIndex(tokens, index);
        ids.push(...this._table(tokens, index, close, parent));
        index = close + 1;
      } else {
        index += 1;
      }
    }
    return ids;
  }

  /** One code block, or several in a row at line breaks when it is longer than one may be. */
  _code(parent: string | null, code: string, language: string | null): string[] {
    const chunks: string[] = [];
    let current = '';
    let currentLength = 0;
    for (let line of splitLinesKeepEnds(code)) {
      let lineLength = cpLength(line);
      while (lineLength > MAX_CODE_LENGTH) {
        if (current) {
          chunks.push(current);
          current = '';
          currentLength = 0;
        }
        const points = Array.from(line);
        chunks.push(points.slice(0, MAX_CODE_LENGTH).join(''));
        line = points.slice(MAX_CODE_LENGTH).join('');
        lineLength -= MAX_CODE_LENGTH;
      }
      if (currentLength + lineLength > MAX_CODE_LENGTH) {
        chunks.push(current);
        current = '';
        currentLength = 0;
      }
      current += line;
      currentLength += lineLength;
    }
    if (current) chunks.push(current);
    const ids: string[] = [];
    for (const chunk of chunks) {
      const blockId = this._id(parent, 'c');
      const component: Json = { id: blockId, component: CODE_BLOCK, code: chunk };
      if (language) {
        component.language = language;
        const tokens = codeTokens(chunk, language);
        if (tokens && tokens.length > 0) component.tokens = tokens;
      }
      ids.push(this._add(parent, component));
    }
    return ids;
  }

  _drop(parent: string | null, blockId: string): void {
    this.out.components.delete(blockId);
    if (parent === null && this.out.top.length > 0 && this.out.top[this.out.top.length - 1] === blockId) {
      this.out.top.pop();
    }
  }

  _list(tokens: Token[], start: number, close: number, parent: string | null): string {
    const opening = tokens[start];
    const ordered = opening.type === 'ordered_list_open';
    const blockId = this._id(parent, 'l');
    const component: Json = { id: blockId, component: LIST, ordered, children: [] };
    // Python `int(attrGet("start") or 1)`: a list that starts at 0 reads as 1.
    if (ordered) component.start = Math.trunc(Number(opening.attrGet('start'))) || 1;
    this._add(parent, component);
    let index = start + 1;
    while (index < close) {
      if (tokens[index].type === 'list_item_open') {
        const itemClose = closeIndex(tokens, index);
        const itemId = this._id(blockId, 'i');
        const item: Json = { id: itemId, component: LIST_ITEM, children: [] };
        this._add(blockId, item);
        const checked = takeTaskMarker(tokens, index + 1, itemClose);
        if (checked !== null) item.checked = checked;
        item.children = this.blocks(tokens, index + 1, itemClose, itemId);
        if (item.children.length === 0) {
          // An empty item still shows its bullet, so it gets an empty-looking line.
          const textId = this._id(itemId, 'p');
          this._add(itemId, { id: textId, component: RICH_TEXT, role: 'body', content: [{ text: ' ' }] });
          item.children = [textId];
        }
        component.children.push(itemId);
        index = itemClose + 1;
      } else {
        index += 1;
      }
    }
    return blockId;
  }

  _table(tokens: Token[], start: number, close: number, parent: string | null): string[] {
    const header: Json[][] = [];
    const rows: Json[][] = [];
    const aligns: string[] = [];
    let section = 'body';
    let row: Json[] | null = null;
    for (let index = start + 1; index < close; index += 1) {
      const token = tokens[index];
      if (token.type === 'thead_open') {
        section = 'head';
      } else if (token.type === 'tbody_open') {
        section = 'body';
      } else if (token.type === 'tr_open') {
        row = [];
      } else if (token.type === 'tr_close' && row !== null) {
        (section === 'head' ? header : rows).push(row);
        row = null;
      } else if ((token.type === 'th_open' || token.type === 'td_open') && row !== null) {
        const style = String(token.attrGet('style') ?? '');
        const match = /text-align:(left|center|right)/.exec(style);
        if (section === 'head') aligns.push(match ? ALIGN[match[1]] : 'start');
        const inline = tokens[index + 1];
        row.push({ content: inline.type === 'inline' ? this.spans(inline.children ?? []) : [] });
      }
    }
    const columns = aligns.length || (rows.length > 0 ? Math.max(...rows.map((r) => r.length)) : 1);
    const blockId = this._id(parent, 't');
    const crowded = [...header, ...rows].some((r) => r.some((cell) => cell.content.length > MAX_CELL_SPANS));
    if (columns > MAX_TABLE_COLUMNS || rows.length > MAX_TABLE_ROWS || rows.length === 0 || crowded) {
      // Too big (or no body) for the table component: keep every cell's words as text.
      const source = [...header, ...rows].map((r) => r.map((cell) => plainOf(cell.content)).join(' · ')).join('\n') || ' ';
      const points = Array.from(source);
      const content: Json[] = [];
      for (let at = 0; at < points.length; at += MAX_SPAN_LENGTH) {
        content.push({ text: points.slice(at, at + MAX_SPAN_LENGTH).join('') });
      }
      this._add(parent, { id: blockId, component: RICH_TEXT, role: 'body', content: content.slice(0, MAX_SPANS) });
      const ids = [blockId];
      for (let begin = MAX_SPANS; begin < content.length; begin += MAX_SPANS) {
        const more = this._id(parent, 't');
        ids.push(this._add(parent, {
          id: more, component: RICH_TEXT, role: 'body', content: content.slice(begin, begin + MAX_SPANS),
        }));
      }
      return ids;
    }
    const component: Json = {
      id: blockId,
      component: TABLE,
      columns: (aligns.length > 0 ? aligns : Array<string>(columns).fill('start')).map((align) => ({ align })),
      rows,
    };
    if (header.length > 0) component.header = header;
    this._add(parent, component);
    return [blockId];
  }
}

/** Index of the token that closes `tokens[start]`. */
export function closeIndex(tokens: Token[], start: number): number {
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    depth += tokens[index].nesting;
    if (depth === 0) return index;
  }
  return tokens.length - 1;
}

/** Strip a leading `[ ]` / `[x]` from the item's first paragraph and return the tick. */
export function takeTaskMarker(tokens: Token[], start: number, end: number): boolean | null {
  for (let index = start; index < end; index += 1) {
    const token = tokens[index];
    if (token.type === 'inline') {
      const children = token.children ?? [];
      if (children.length > 0 && children[0].type === 'text') {
        const match = TASK.exec(children[0].content);
        if (match) {
          children[0].content = children[0].content.slice(match[0].length);
          return match[1].toLowerCase() === 'x';
        }
      }
      return null;
    }
    if (token.type !== 'paragraph_open') return null;
  }
  return null;
}

export function tagAt(tags: readonly InlineTag[], indexText: string): InlineTag {
  const index = parseInt(indexText, 10);
  return index < tags.length ? tags[index] : { action: 'text', value: null, source: '' };
}

/** `href` when it can be passed to the Host as a link target. */
export function linkTarget(href: string): string | null {
  return linkReference(href);
}

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => sameJson(item, right[index]));
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const a = Object.keys(left);
    const b = Object.keys(right);
    return a.length === b.length && a.every((key) => key in right && sameJson((left as Json)[key], (right as Json)[key]));
  }
  return false;
}

function withoutText(span: Json): Json {
  const { text: _text, ...rest } = span;
  return rest;
}

/**
 * Turn inline tokens into spans: text with marks and, for a link, an `openUrl` action. `tags` are the LP-MDX
 * inline tags whose sentinels the text tokens carry. With `math` (LP-MDX) each formula is a span of its own, its
 * source as `text` and `math` the TeX the typesetter reads, `{tex, display}`; otherwise a formula is its source
 * as text.
 */
export function inlineSpans(children: Token[], tags: readonly InlineTag[] = [], options: { math?: boolean } = {}): Json[] {
  const math = options.math ?? false;
  const spans: Json[] = [];
  const marks: string[] = [];
  const links: (string | null)[] = [];

  const attributes = (extra: readonly string[] = []): Json => {
    const span: Json = {};
    const spanMarks = [...new Set([...marks, ...extra])];
    if (spanMarks.length > 0) span.marks = spanMarks;
    let link: string | null = null;
    for (let index = links.length - 1; index >= 0; index -= 1) {
      if (links[index] !== null) {
        link = links[index];
        break;
      }
    }
    if (link !== null) span.action = { functionCall: { call: 'openUrl', args: { url: link } } };
    return span;
  };

  const emit = (input: string, extra: readonly string[] = []): void => {
    // A span holds at most MAX_SPAN_LENGTH characters; longer text continues in the next span.
    let text = input;
    while (text.length > MAX_SPAN_LENGTH && cpLength(text) > MAX_SPAN_LENGTH) {
      const points = Array.from(text);
      emit(points.slice(0, MAX_SPAN_LENGTH).join(''), extra);
      text = points.slice(MAX_SPAN_LENGTH).join('');
    }
    if (!text) return;
    const span: Json = { text, ...attributes(extra) };
    const last = spans[spans.length - 1];
    if (last && sameJson(withoutText(last), withoutText(span)) && cpLength(last.text) + cpLength(text) <= MAX_SPAN_LENGTH) {
      last.text += text;
    } else {
      spans.push(span);
    }
  };

  const restore = (text: string): string =>
    tags.length > 0 ? text.replace(SENTINEL, (...match) => tagAt(tags, match[1] as string).source) : text;

  const removeLast = (list: (string | null)[], value: string): void => {
    const at = list.lastIndexOf(value);
    if (at >= 0) list.splice(at, 1);
  };

  const taggedText = (text: string): void => {
    const pieces = text.split(SENTINEL);
    pieces.forEach((piece, position) => {
      if (position % 2 === 0) {
        emit(piece);
        return;
      }
      const index = parseInt(piece, 10);
      const tag = index < tags.length ? tags[index] : null;
      if (tag === null) return;
      if (tag.action === 'mark+' && tag.value !== null) marks.push(tag.value);
      else if (tag.action === 'mark-' && tag.value !== null && marks.includes(tag.value)) removeLast(marks, tag.value);
      else if (tag.action === 'link+') links.push(tag.value);
      else if (tag.action === 'link-' && links.length > 0) links.pop();
      else if (tag.action === 'cite' && tag.value !== null) {
        const payload = JSON.parse(tag.value);
        const index = Math.trunc(Number(payload.index));
        spans.push({ text: `[${index}]`, cite: { sourceId: String(payload.sourceId), index, sources: { path: '/answer/sources' } } });
      } else if (tag.action === 'entity' && tag.value !== null) {
        const payload = JSON.parse(tag.value);
        spans.push({ text: String(payload.name), entity: { entityId: String(payload.entityId), entities: { path: '/answer/entities' } } });
      }
    });
  };

  for (const token of children) {
    const kind = token.type;
    if (kind === 'text') {
      if (tags.length > 0 && token.content.includes(SENTINEL_OPEN)) taggedText(token.content);
      else emit(token.content);
    } else if (kind === 'softbreak') {
      emit(' ');
    } else if (kind === 'hardbreak') {
      emit('\n');
    } else if (kind === 'code_inline') {
      emit(restore(token.content), ['code']);
    } else if (kind === 'math_inline' || kind === 'math_inline_double') {
      const tex = restore(token.content);
      const delimiter = kind === 'math_inline_double' ? '$$' : '$';
      if (math && pyStrip(tex)) {
        spans.push({ text: `${delimiter}${tex}${delimiter}`, ...attributes(), math: { tex, display: kind === 'math_inline_double' } });
      } else {
        // A Markdown answer keeps the source the reader wrote.
        emit(`${delimiter}${tex}${delimiter}`);
      }
    } else if (kind.endsWith('_open') && kind.slice(0, -5) in MARK_TOKENS) {
      marks.push(MARK_TOKENS[kind.slice(0, -5)]);
    } else if (kind.endsWith('_close') && kind.slice(0, -6) in MARK_TOKENS) {
      const mark = MARK_TOKENS[kind.slice(0, -6)];
      // Close the innermost open mark of this kind.
      if (marks.includes(mark)) removeLast(marks, mark);
    } else if (kind === 'link_open') {
      links.push(linkTarget(restore(String(token.attrGet('href') || ''))));
    } else if (kind === 'link_close') {
      if (links.length > 0) links.pop();
    } else if (kind === 'image') {
      // Inline spans cannot draw images. Keep their description and a link to the image.
      const alt = plainOf(inlineSpans(token.children ?? [], tags));
      const source = imageReference(restore(String(token.attrGet('src') || '')));
      const target = source !== null ? linkTarget(source) : null;
      links.push(target);
      emit(alt);
      links.pop();
    } else if (kind === 'html_inline') {
      emit(restore(token.content));
    }
  }
  // A span may not be empty; a trailing hard break alone says nothing.
  while (spans.length > 0 && spans[spans.length - 1].text === '\n') spans.pop();
  return spans;
}

export function plainOf(content: Json[]): string {
  return content.map((span) => String(span.text)).join('');
}

/** The words a component shows, for fallbacks and diagnostics. */
export function plainText(component: Json): string {
  return plainOf(component.content ?? []);
}
