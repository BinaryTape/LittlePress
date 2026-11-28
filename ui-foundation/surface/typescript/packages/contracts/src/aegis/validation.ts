import validate from "../generated/aegisValidator.cjs";
import { aegisContractSchema, type AegisArtifact } from "../generated/aegisContract.js";

export const limits = aegisContractSchema["x-resource-limits"];
export type AegisIssue = { path: string; message: string };
const encoder = new TextEncoder();

/** Copy finite JSON without invoking getters or toJSON, before using the fixed owner schema. */
export function snapshotJson(input: unknown, maxBytes: number = limits.json_bytes, maxDepth: number = limits.container_depth): { value: unknown } | { issue: AegisIssue } {
  let budget: number = maxBytes;
  const ancestors = new Set<object>();
  function textBytes(text: string): number {
    if (text.length > maxBytes) throw new Error("JSON exceeds byte limit");
    for (const char of text) {
      const code = char.codePointAt(0)!;
      if (code >= 0xd800 && code <= 0xdfff) throw new Error("JSON must contain valid Unicode text");
    }
    return encoder.encode(text).length;
  }
  function copy(value: unknown, depth: number): unknown {
    budget -= 1;
    if (budget < 0) throw new Error("JSON exceeds byte limit");
    if (typeof value === "string") {
      budget -= textBytes(value);
      if (budget < 0) throw new Error("JSON exceeds byte limit");
      return value;
    }
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "object" || value === null) throw new Error("Values must be finite JSON data");
    if (depth >= maxDepth || ancestors.has(value)) {
      throw new Error("JSON must be acyclic and contain at most 32 nested containers");
    }
    const array = Array.isArray(value);
    if (!array && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new Error("Values must be plain JSON objects or arrays");
    }
    if (Object.getOwnPropertySymbols(value).length) throw new Error("JSON keys must be strings");
    const keys = array ? undefined : Object.keys(value);
    const size = array ? value.length : keys!.length;
    if (size > budget) throw new Error("JSON exceeds byte limit");
    ancestors.add(value);
    const result: Record<string, unknown> | unknown[] = array ? [] : Object.create(null);
    const names = array ? Array.from({ length: size }, (_, index) => String(index)) : keys!;
    const ownNames = Object.getOwnPropertyNames(value);
    if (ownNames.length !== names.length + (array ? 1 : 0)
      || ownNames.some((name) => array ? name !== "length" && !names.includes(name) : !names.includes(name))) {
      throw new Error("JSON cannot contain hidden fields or toJSON");
    }
    for (const name of names) {
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      if (!descriptor || !("value" in descriptor)) throw new Error("JSON cannot contain accessors or sparse arrays");
      if (!array) budget -= textBytes(name);
      const child = copy(descriptor.value, depth + 1);
      if (Array.isArray(result)) result.push(child);
      else result[name] = child;
    }
    ancestors.delete(value);
    return result;
  }
  try {
    // A JSON text input is bounded before parsing; object inputs are copied before validation.
    const parsed = typeof input === "string"
      ? (textBytes(input) <= maxBytes ? JSON.parse(input) : undefined)
      : input;
    const value = copy(parsed, 0);
    if (encoder.encode(JSON.stringify(value)).length > maxBytes) {
      throw new Error("JSON exceeds byte limit");
    }
    return { value };
  } catch {
    // No parser error, getter exception or supplied value crosses the public error boundary.
    return { issue: { path: "", message: "Expected finite, acyclic JSON within 64 KiB and 32 container levels, with valid Unicode and no accessors" } };
  }
}

export function artifactIssues(value: unknown): AegisIssue[] {
  if (validate(value)) return [];
  return (validate.errors ?? []).map((error) => {
    // Missing properties come from the owner schema. Unknown keys come from input
    // and can contain business values, so report their parent without echoing them.
    const field = error.params.missingProperty;
    const suffix = typeof field === "string" ? `/${field.replaceAll("~", "~0").replaceAll("/", "~1")}` : "";
    const invalidPortName = error.keyword === "additionalProperties"
      && (error.instancePath === "/inputs" || error.instancePath === "/outputs");
    const message = invalidPortName
      ? "Port names must start with an ASCII letter, contain only ASCII letters, digits or underscore, and have at most 64 characters"
      : error.message ?? `Must satisfy ${error.keyword}`;
    return { path: `${error.instancePath}${suffix}`, message };
  });
}

export function isAegisArtifact(value: unknown): value is AegisArtifact {
  return validate(value);
}
