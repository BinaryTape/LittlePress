/**
 * Data-binding resolution for A2UI dynamic values.
 *
 * Three shapes reach a component property:
 *   - literal                          -> used as is
 *   - `{"path": "/data/..."}`          -> JSON Pointer into the data model
 *   - `{"call": "fn", "args": {...}}`  -> a catalog client function in a value slot
 *
 * Inside a `{componentId, path}` child template the pointers are *relative*
 * (`title`, not `/data/related/0/title`), so every resolve carries the item
 * pointer of the row being drawn.
 *
 * v1.0 has no `DynamicObject`: whole-object bindings (cover image, chapter
 * list) arrive as `DynamicValue`, which also accepts scalars. Type safety is
 * the governance layer's job at compile time; the renderer does defensive
 * checks here (ADR 0004, N1 disposition 3).
 */
import { createCalculationSession, isCalculationCall, type CalculationSession } from "../controls/calculations.ts";
import { isDataBinding, isFunctionCall, isRecord, type A2uiFunctionCall } from "./messages.ts";
import { readPointer } from "./pointer.ts";

export type BindingContext = {
  /** `{data: ..., runtimeState: ...}` — the whole surface data model. */
  dataModel: unknown;
  /** Pointer of the current template row, e.g. `/data/related/0`. */
  itemPointer: string | null;
  /** A cache and evaluation budget owned by the current merged input snapshot. */
  calculations?: CalculationSession;
};

export type ValueFunction = (args: Record<string, unknown>, context: BindingContext) => unknown;

export function resolvePointerIn(context: BindingContext, path: string): unknown {
  if (path.startsWith("/")) return readPointer(context.dataModel, path);
  if (!context.itemPointer) return undefined;
  return readPointer(context.dataModel, `${context.itemPointer}/${path}`);
}

/**
 * `formatDuration(ms)` is the only catalog function that returns a value; the
 * other three (`openUrl`, `openHostAdapter`, `toggleLocalFlag`) are void
 * client effects and are dispatched through the action channel instead.
 */
export const defaultValueFunctions: Readonly<Record<string, ValueFunction>> = {
  formatDuration(args, context) {
    const ms = resolveNumber(args.ms, context);
    if (ms === null || ms <= 0) return null;
    const totalMinutes = Math.round(ms / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes} min`;
  },
};

export function callValueFunction(
  call: A2uiFunctionCall,
  context: BindingContext,
  functions: Readonly<Record<string, ValueFunction>> = defaultValueFunctions,
): unknown {
  const implementation = functions[call.call];
  if (!implementation) return null;
  return implementation(isRecord(call.args) ? call.args : {}, context);
}

function resolveCalculation(value: unknown, context: BindingContext, numeric = false): unknown {
  const session = context.calculations ?? createCalculationSession((path, itemPointer) => {
    const current = { ...context, itemPointer };
    const absolute = readBindingPointer({ path }, current);
    return absolute === "/data" || absolute?.startsWith("/data/")
      ? { value: resolvePointerIn(current, path) }
      : { error: { kind: "calculation-error", code: "invalid_calculation" } };
  });
  return session.resolve(value, context.itemPointer, numeric);
}

export function resolveValue(
  value: unknown,
  context: BindingContext,
  functions: Readonly<Record<string, ValueFunction>> = defaultValueFunctions,
): unknown {
  if (value === undefined || value === null) return undefined;
  if (isDataBinding(value)) return resolvePointerIn(context, value.path);
  if (isFunctionCall(value)) {
    if (isCalculationCall(value)) {
      return resolveCalculation(value, context);
    }
    return callValueFunction(value, context, functions);
  }
  return value;
}

/** Display text for one already-resolved value. Empty strings fall back to nothing. */
export function resolvedString(resolved: unknown): string | null {
  if (typeof resolved === "string") return resolved.length > 0 ? resolved : null;
  if (typeof resolved === "number" && Number.isFinite(resolved)) return String(resolved);
  if (typeof resolved === "boolean") return String(resolved);
  return null;
}

export function resolveString(
  value: unknown,
  context: BindingContext,
  functions?: Readonly<Record<string, ValueFunction>>,
): string | null {
  return resolvedString(resolveValue(value, context, functions));
}

export function resolveNumber(
  value: unknown,
  context: BindingContext,
  functions?: Readonly<Record<string, ValueFunction>>,
): number | null {
  const resolved = isCalculationCall(value) ? resolveCalculation(value, context, true) : resolveValue(value, context, functions);
  if (typeof resolved === "number" && Number.isFinite(resolved)) return resolved;
  if (typeof resolved === "string" && resolved.trim() !== "" && Number.isFinite(Number(resolved))) {
    return Number(resolved);
  }
  return null;
}

export function resolveBoolean(
  value: unknown,
  context: BindingContext,
  functions?: Readonly<Record<string, ValueFunction>>,
): boolean | null {
  const resolved = resolveValue(value, context, functions);
  return typeof resolved === "boolean" ? resolved : null;
}

export function resolveStringList(
  value: unknown,
  context: BindingContext,
  functions?: Readonly<Record<string, ValueFunction>>,
): string[] {
  const resolved = resolveValue(value, context, functions);
  if (!Array.isArray(resolved)) return [];
  return resolved.filter((item): item is string => typeof item === "string");
}

export function resolveRecordList(
  value: unknown,
  context: BindingContext,
  functions?: Readonly<Record<string, ValueFunction>>,
): Record<string, unknown>[] {
  const resolved = resolveValue(value, context, functions);
  if (!Array.isArray(resolved)) return [];
  return resolved.filter(isRecord);
}

/** Pointer of an array binding, needed to address rows in `itemAction` context. */
export function readBindingPointer(value: unknown, context: BindingContext): string | null {
  if (!isDataBinding(value)) return null;
  if (value.path.startsWith("/")) return value.path;
  return context.itemPointer ? `${context.itemPointer}/${value.path}` : null;
}
