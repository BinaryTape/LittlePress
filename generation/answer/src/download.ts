// What an LP-MDX `<download>` may save, and the name it saves under.
// Backed by the shared Rust WASM core.
import { dumpCoreJson, sanitizeJson, wasmCore } from './_core.js';

export const DEFAULT_FILENAME = 'download';
export const MAX_FILENAME_BASE = 80;
export type Shape = 'objects' | 'rows';

export function safeFilename(name: string, format: string): string {
  return wasmCore().safeFilename(name, format);
}

export function tableShape(value: unknown): Shape | null {
  if (!Array.isArray(value)) return null;
  const shape = wasmCore().tableShape(dumpCoreJson(sanitizeJson(value)));
  return shape === 'objects' || shape === 'rows' ? shape : null;
}

export function unicodeClash(rows: Iterable<Record<string, unknown>>, columns: readonly string[]): string | null {
  return wasmCore().unicodeClash(dumpCoreJson(sanitizeJson([...rows])), [...columns]) ?? null;
}

export function leadingBom(rows: readonly unknown[], columns: readonly string[]): boolean {
  return wasmCore().leadingBom(dumpCoreJson(sanitizeJson(rows)), [...columns]);
}

export function exported(path: string, exports: readonly string[]): boolean {
  return wasmCore().exported(path, [...exports]);
}
