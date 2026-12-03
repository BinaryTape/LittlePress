// The LP-MDX authoring guide: rendered by the shared Rust WASM core.
import { wasmCore } from './_core.js';

let cachedGuide: string | null = null;

/** The guide as Markdown, the same text on every call. */
export function authoringGuide(): string {
  if (cachedGuide === null) cachedGuide = wasmCore().authoringGuide();
  return cachedGuide;
}

export function authoringGuideSha256(): string {
  return wasmCore().authoringGuideSha256();
}
