import { writePointer } from "../core/pointer.ts";
import type { InputDraft } from "./inputDrafts.ts";

/*
 * A surface keeps two kinds of local writes on top of the Host's data model: input drafts (what
 * the user typed or picked) and local overrides (what `setValue` and `toggleLocalFlag` wrote).
 * Whichever was written last at a path wins, for what the field shows and what a form submits:
 * a user edit after a `setValue` replaces it, and a later `setValue` replaces an earlier edit.
 * So each write clears the other kind at every path it overlaps (the same path, above or below).
 */

/** Whether one JSON Pointer is the other, or lies above or below it. */
export function pathsOverlap(a: string, b: string): boolean {
  return a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);
}

/** The local overrides left after the user edits the field at `path`. */
export function overridesAfterEdit(
  overrides: Readonly<Record<string, unknown>>,
  path: string,
): Readonly<Record<string, unknown>> {
  const kept = Object.entries(overrides).filter(([target]) => !pathsOverlap(target, path));
  return kept.length === Object.keys(overrides).length ? overrides : Object.fromEntries(kept);
}

/** The input drafts left after a local action writes `path`. */
export function draftsAfterLocalWrite(
  drafts: Readonly<Record<string, InputDraft>>,
  path: string,
): Readonly<Record<string, InputDraft>> {
  const kept = Object.entries(drafts).filter(([, draft]) => !pathsOverlap(draft.change.path, path));
  return kept.length === Object.keys(drafts).length ? drafts : Object.fromEntries(kept);
}

/** `model` with the local overrides written over it. */
export function applyLocalOverrides(model: unknown, overrides: Readonly<Record<string, unknown>>): unknown {
  let result = model;
  for (const [path, value] of Object.entries(overrides)) result = writePointer(result, path, value);
  return result;
}
