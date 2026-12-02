// Compile Markdown into A2UI whole-answer components.
// Backed by the shared Rust WASM core.
import { highlightCallback, wasmCore } from './_core.js';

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

export const SENTINEL_OPEN = '\ue000';
export const SENTINEL_CLOSE = '\ue001';

/** Number of Unicode scalar code points in `text`. */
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

/** `text[start:end]` by Unicode code points. */
export function cpSlice(text: string, start: number, end?: number): string {
  return Array.from(text).slice(start, end).join('');
}

export class Compiled {
  top: string[] = [];
  components: Map<string, Json> = new Map();
  data: Json = {};
  diagnostics: Record<string, string>[] = [];
  openLast = true;
  scripts: Map<string, Uint8Array> = new Map();
  mathOverflow: Json[] = [];

  ordered(): Json[] {
    return [...this.components.values()];
  }
}

export function compiledFromCoreJson(raw: string): Compiled {
  const payload = JSON.parse(raw) as {
    top?: string[];
    components?: Record<string, Json>;
    data?: Json;
    diagnostics?: Record<string, string>[];
    open_last?: boolean;
    scripts?: Record<string, string>;
    math_overflow?: string[];
  };
  const compiled = new Compiled();
  compiled.top = Array.isArray(payload.top) ? [...payload.top] : [];
  if (payload.components && typeof payload.components === 'object') {
    for (const [id, component] of Object.entries(payload.components)) {
      compiled.components.set(id, component);
    }
  }
  compiled.data = payload.data && typeof payload.data === 'object' ? payload.data : {};
  compiled.diagnostics = Array.isArray(payload.diagnostics) ? payload.diagnostics : [];
  compiled.openLast = payload.open_last ?? true;
  if (payload.scripts && typeof payload.scripts === 'object') {
    for (const [key, b64] of Object.entries(payload.scripts)) {
      compiled.scripts.set(key, new Uint8Array(Buffer.from(b64, 'base64')));
    }
  }
  if (Array.isArray(payload.math_overflow)) {
    for (const id of payload.math_overflow) {
      const comp = compiled.components.get(id);
      if (comp !== undefined) compiled.mathOverflow.push(comp);
    }
  }
  return compiled;
}

export function compileMarkdown(text: string): Compiled {
  const raw = wasmCore().compilePartial(
    text,
    'markdown',
    JSON.stringify({ final_frame: true }),
    highlightCallback,
  );
  return compiledFromCoreJson(raw);
}

export function linkTarget(href: string): string | null {
  return wasmCore().linkTarget(href) ?? null;
}

export function plainText(component: Json): string {
  return wasmCore().plainText(JSON.stringify(component));
}
