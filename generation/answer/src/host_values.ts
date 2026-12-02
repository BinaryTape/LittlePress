// Shared validation helpers for Host-supplied URLs, display text and stable IDs.
// Backed by the shared Rust WASM core.
import { wasmCore } from './_core.js';

export const MAX_HTTPS_URL_LENGTH = 2048;
export const MAX_STABLE_ID_LENGTH = 120;

export function httpsUrl(value: unknown, maxLen: number = MAX_HTTPS_URL_LENGTH): string | null {
  if (typeof value !== 'string') return null;
  return wasmCore().httpsUrl(value, maxLen) ?? null;
}

export function asciiHttpsUrl(value: unknown, maxLen: number = MAX_HTTPS_URL_LENGTH): string | null {
  if (typeof value !== 'string') return null;
  return wasmCore().asciiHttpsUrl(value, maxLen) ?? null;
}

export function imageReference(value: unknown, maxLen?: number): string | null {
  if (typeof value !== 'string') return null;
  return wasmCore().imageReference(value, maxLen ?? null) ?? null;
}

export function linkReference(value: unknown, maxLen: number = MAX_HTTPS_URL_LENGTH): string | null {
  if (typeof value !== 'string') return null;
  return wasmCore().linkReference(value, maxLen) ?? null;
}

export function displayText(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  return wasmCore().displayText(value, maxLen) ?? null;
}

export function stableId(value: unknown, maxLen: number = MAX_STABLE_ID_LENGTH): string | null {
  if (typeof value !== 'string') return null;
  return wasmCore().stableId(value, maxLen) ?? null;
}

export function nfcKey(value: string): string {
  return wasmCore().nfcKey(value);
}

export function hasDuplicateNfcIds(ids: Iterable<string>): boolean {
  return wasmCore().hasDuplicateNfcIds([...ids]);
}
