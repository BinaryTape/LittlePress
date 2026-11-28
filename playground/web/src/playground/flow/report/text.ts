/**
 * Whether a field has text. The page checks a request to name common mistakes early; the
 * service has the last word, so a rare character the two judge differently (JavaScript's
 * `trim()` and Python's `str.strip()` disagree on a few control characters) is caught by its
 * 422 instead of being copied here.
 *
 * This file imports nothing, so Node can run the tests directly.
 */

/** Whether `value` is a string with text in it after trimming whitespace from both ends. */
export function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}
