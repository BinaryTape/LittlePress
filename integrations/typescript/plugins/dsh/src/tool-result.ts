import type { JsonValue } from "./widget.js";

type ParseContext = { source?: string };

const MAX_EXACT_DIGITS = 15;
const INTEGER = /^-?\d+$/u;

/** Whether a JSON number token reads back as exactly the value its text names. */
function exactNumber(source: string, value: number): boolean {
  if (!Number.isFinite(value) || Object.is(value, -0)) return false;
  if (INTEGER.test(source)) return Number.isSafeInteger(value);
  const mantissa = source.replace(/^-/u, "").replace(/[eE].*$/u, "").replace(".", "");
  const digits = mantissa.replace(/^0+/u, "").replace(/0+$/u, "");
  return digits.length <= MAX_EXACT_DIGITS;
}

/**
 * Read a business tool's text result as JSON when that is lossless, so the card service
 * can bind its fields. Text that is not a JSON object or array stays one string. A
 * number whose text cannot round-trip through a JavaScript number, such as an ID
 * beyond 2^53 or a value with more than 15 significant digits, keeps its exact text
 * as a string instead of being rounded. Runtimes without JSON source access keep the
 * whole result as text.
 */
export function structuredToolResult(text: string): JsonValue {
  const trimmed = text.trim();
  if (!/^[[{]/u.test(trimmed)) return text;
  let supported = true;
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(trimmed, (_key, value: unknown, context?: ParseContext) => {
      if (typeof value !== "number") return value;
      if (typeof context?.source !== "string") {
        supported = false;
        return value;
      }
      return exactNumber(context.source, value) ? value : context.source;
    }) as JsonValue;
  } catch {
    return text;
  }
  return supported && parsed !== null && typeof parsed === "object" ? parsed : text;
}
