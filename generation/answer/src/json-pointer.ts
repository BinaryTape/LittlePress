// Small RFC 6901 reader backed by the shared Rust WASM core.
import { dumpCoreJson, sanitizeJson, wasmCore } from './_core.js';

/** Returned by `resolvePointer` when the pointer dangles. */
export const MISSING: unique symbol = Symbol('MISSING');

/** Resolve an absolute JSON Pointer, returning `MISSING` when it dangles. */
export function resolvePointer(document: unknown, pointer: string): unknown {
  if (pointer === '') return document;
  if (!pointer.startsWith('/')) return MISSING;
  const raw = wasmCore().resolvePointer(dumpCoreJson(sanitizeJson(document)), pointer);
  const parsed = JSON.parse(raw) as { found: boolean; value?: unknown };
  return parsed.found ? parsed.value : MISSING;
}

/** Whether an absolute JSON Pointer resolves inside `document`. */
export function pointerExists(document: unknown, pointer: string): boolean {
  return resolvePointer(document, pointer) !== MISSING;
}
