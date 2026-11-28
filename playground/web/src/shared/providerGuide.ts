/*
 * What a pasted key was meant to be. `cleanPastedKey` covers the mistake that pastes best: a
 * whole `.env` line copied along with the value. Page-side only: the service still validates
 * what it stores.
 */

/** A variable assignment, as a copied `.env` line or shell export arrives. */
const ENV_ASSIGNMENT = /^(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*)$/s;

/**
 * A key as it was meant to be pasted, from whatever was actually pasted.
 *
 * Removes the `NAME=` of a copied `.env` line, an `export`, a `Bearer ` prefix, the quotes a
 * shell example carries, and the line breaks of a wrapped copy. Anything else is left alone: a
 * key that is wrong for another reason must still reach the provider's own answer.
 */
export function cleanPastedKey(raw: string): string {
  let value = raw.trim();
  const assignment = ENV_ASSIGNMENT.exec(value);
  if (assignment) value = assignment[1].trim();
  value = value.replace(/^Bearer\s+/i, "").trim();
  for (let round = 0; round < 2; round += 1) {
    const unquoted = value.replace(/^["'`]+/, "").replace(/["'`]+$/, "").trim();
    if (unquoted === value) break;
    value = unquoted;
  }
  return value.replace(/\s+/g, "");
}
