// Date/time input bound normalization backed by the shared Rust WASM core.
import { wasmCore } from './_core.js';

/** A fixed-width date/time value suitable for ordering, else `null`. */
export function normalizeInputBound(value: string, inputType: string): string | null {
  return wasmCore().normalizeInputBound(value, inputType) ?? null;
}
