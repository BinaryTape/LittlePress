// Turn an `<svg>` written in an LP-MDX answer into a script-block program that draws it.
// Backed by the shared Rust WASM core.
import { AnswerCoreError, parseCoreError, wasmCore } from './_core.js';

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const XLINK_NS = 'http://www.w3.org/1999/xlink';
export const DEFAULT_FALLBACK = 'Image';
export const MAX_NODES = 4000;
export const MAX_DEPTH = 64;
export const MAX_USE_DEPTH = 8;

export class SvgError extends Error {
  readonly code: string;
  readonly detail: string;

  constructor(code: string, detail: string) {
    super(detail);
    this.name = 'SvgError';
    this.code = code;
    this.detail = detail;
  }
}

export function svgProgram(markup: string): [string, string] {
  try {
    const parsed = JSON.parse(wasmCore().svgProgram(markup)) as { program: string; fallback: string };
    return [parsed.program, parsed.fallback];
  } catch (error) {
    if (error instanceof AnswerCoreError) throw error;
    const err = parseCoreError(error);
    throw new SvgError(err.code || 'script_invalid', err.message);
  }
}

export function svgFallback(markup: string): string {
  return wasmCore().svgFallback(markup);
}
