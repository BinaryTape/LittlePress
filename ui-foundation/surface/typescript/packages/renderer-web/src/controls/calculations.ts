import { calculationSpec } from "./calculations.generated.ts";
import { foundationCatalogId } from "../core/catalog.generated.ts";
import { rendererCatalogId } from "../core/catalog/catalog-index.generated.ts";
import { isDataBinding, isFunctionCall, isRecord } from "../core/messages.ts";

/** A failure is deliberately separate from JSON null and from a valid zero amount. */
export type CalculationFailure = {
  kind: "calculation-error";
  code: "invalid_integer" | "invalid_input" | "division_by_zero" | "calculation_overflow" | "calculation_budget" | "invalid_calculation" | "unsupported_currency";
  path?: string;
  message?: string;
};
type Rational = { numerator: bigint; denominator: bigint };
type Value = Rational | string;
type Result = { ok: true; value: Value } | { ok: false; error: CalculationFailure };
export type CalculationRead = { value: unknown } | { error: CalculationFailure };
export type CalculationSession = ReturnType<typeof createCalculationSession>;
const definitions = new Map<string, { arguments: Readonly<Record<string, string>> }>(calculationSpec.functions.map(definition => [definition.name, definition]));
const maximum = BigInt(calculationSpec.limits.max_safe_integer);
const limits = { maxDepth: calculationSpec.limits.max_depth, maxCalls: calculationSpec.limits.max_calls_per_evaluation };

export function isCalculationCall(value: unknown): boolean {
  return isFunctionCall(value) && definitions.has(value.call);
}
export function isCalculationFailure(value: unknown): value is CalculationFailure {
  return isRecord(value) && value.kind === "calculation-error" && typeof value.code === "string";
}
export function calculationMessage(error: CalculationFailure, locale?: unknown): string {
  if (error.message) return error.message;
  if (typeof locale === "string" && locale.toLowerCase().startsWith("zh")) {
    switch (error.code) {
      case "invalid_integer": return "请输入有效整数，或选择整数选项后重新计算。";
      case "invalid_input": return "请修改输入或选择可用的选项后重新计算。";
      case "division_by_zero": return "除数不能为 0，请修改除数后重新计算。";
      case "calculation_overflow": return "结果超出支持的计算范围，请减小输入后重试。";
      case "unsupported_currency": return "当前币种不支持本地计算。";
      case "calculation_budget": return "计算超过支持的大小，请重新生成内容。";
      default: return "无法计算，请重新生成内容。";
    }
  }
  switch (error.code) {
    case "invalid_integer": return "Enter a valid whole number or choose an integer option to calculate this amount.";
    case "invalid_input": return "Correct the input or choose an available option to calculate this amount.";
    case "division_by_zero": return "The divisor cannot be zero. Change the divisor to calculate this amount.";
    case "calculation_overflow": return "This result exceeds the supported calculation range. Reduce the input and try again.";
    case "unsupported_currency": return "This currency is not supported for local calculation.";
    case "calculation_budget": return "This calculation exceeds the supported size.";
    default: return "This amount cannot be calculated. Generate the content again.";
  }
}
function failed(code: CalculationFailure["code"], path?: string): Result {
  return { ok: false, error: { kind: "calculation-error", code, ...(path ? { path } : {}) } };
}
function abs(value: bigint): bigint { return value < 0n ? -value : value; }
function gcd(left: bigint, right: bigint): bigint {
  while (right !== 0n) [left, right] = [right, left % right];
  return abs(left);
}
function rational(numerator: bigint, denominator = 1n): Result {
  if (denominator === 0n) return failed("division_by_zero");
  if (denominator < 0n) { numerator = -numerator; denominator = -denominator; }
  const divisor = gcd(numerator, denominator);
  numerator /= divisor;
  denominator /= divisor;
  return abs(numerator) > maximum || denominator > maximum
    ? failed("calculation_overflow")
    : { ok: true, value: { numerator, denominator } };
}
function integer(value: unknown): Result {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) return failed("invalid_integer");
    return Number.isSafeInteger(value) ? rational(BigInt(value)) : failed("calculation_overflow");
  }
  if (typeof value !== "string" || value.length > 512 || !/^[+-]?[0-9]+$/.test(value)) return failed("invalid_integer");
  const parsed = BigInt(value);
  return abs(parsed) <= maximum ? rational(parsed) : failed("calculation_overflow");
}
function rounded(value: Rational): bigint {
  const magnitude = abs(value.numerator);
  const quotient = magnitude / value.denominator;
  const bump = (magnitude % value.denominator) * 2n >= value.denominator ? 1n : 0n;
  return (value.numerator < 0n ? -1n : 1n) * (quotient + bump);
}
function money(value: Rational): string {
  const minor = rounded(value);
  const absolute = abs(minor);
  return `CNY ${minor < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

/** Keep terminal display exact; recurring decimals use the reduced fraction. */
function displayRational(value: Rational): string | number {
  if (value.denominator === 1n) return Number(value.numerator);
  let factors = value.denominator;
  for (const prime of [2n, 5n]) while (factors % prime === 0n) factors /= prime;
  if (factors !== 1n) return `${value.numerator}/${value.denominator}`;
  const magnitude = abs(value.numerator);
  let remainder = magnitude % value.denominator;
  let decimal = "";
  // With a safe-integer denominator made of 2s and 5s this terminates in at most 53 digits.
  while (remainder !== 0n) {
    remainder *= 10n;
    decimal += String(remainder / value.denominator);
    remainder %= value.denominator;
  }
  return `${value.numerator < 0n ? "-" : ""}${magnitude / value.denominator}.${decimal}`;
}

/** One input snapshot owns this budget and cache. A new edit or Host update gets a new session. */
export function createCalculationSession(read: (path: string, itemPointer: string | null) => CalculationRead) {
  const cache = new Map<string, Result>();
  let calls = 0;
  function evaluate(value: unknown, itemPointer: string | null, depth: number): Result {
    if (isDataBinding(value)) {
      if (Object.keys(value).some(key => key !== "path")) return failed("invalid_calculation");
      const resolved = read(value.path, itemPointer);
      if ("error" in resolved) return { ok: false, error: resolved.error };
      // Strings are only consumed by parseInteger or the currency parameter.
      if (typeof resolved.value === "string") return { ok: true, value: resolved.value };
      const result = integer(resolved.value);
      return result.ok ? result : { ok: false, error: { ...result.error, path: value.path } };
    }
    if (typeof value === "number") return integer(value);
    if (typeof value === "string") return { ok: true, value };
    if (!isFunctionCall(value) || !definitions.has(value.call) || !isRecord(value.args)
      || (value.catalogId !== undefined && ![calculationSpec.catalog.id, foundationCatalogId, rendererCatalogId].includes(value.catalogId))
      || Object.keys(value).some(key => !["call", "args", "catalogId"].includes(key))) return failed("invalid_calculation");
    if (depth >= limits.maxDepth || ++calls > limits.maxCalls) return failed("calculation_budget");
    const fields = Object.keys(definitions.get(value.call)!.arguments);
    if (Object.keys(value.args).length !== fields.length || fields.some(field => !(field in value.args!))) return failed("invalid_calculation");
    const args: Value[] = [];
    for (const field of fields) {
      const argument = evaluate(value.args[field], itemPointer, depth + 1);
      if (!argument.ok) return argument;
      args.push(argument.value);
    }
    const [left, right] = args;
    if (value.call === "parseInteger") {
      return typeof left === "string" ? integer(left)
        : left.denominator === 1n ? { ok: true, value: left } : failed("invalid_integer");
    }
    if (value.call === "formatMoney") {
      if (right !== "CNY") return failed("unsupported_currency");
      return typeof left === "string" ? failed("invalid_calculation") : { ok: true, value: money(left) };
    }
    if (typeof left === "string") return failed("invalid_calculation");
    if (value.call === "roundMinor") return rational(rounded(left));
    if (typeof right === "string") return failed("invalid_calculation");
    switch (value.call) {
      case "add": return rational(left.numerator * right.denominator + right.numerator * left.denominator, left.denominator * right.denominator);
      case "subtract": return rational(left.numerator * right.denominator - right.numerator * left.denominator, left.denominator * right.denominator);
      case "multiply": return rational(left.numerator * right.numerator, left.denominator * right.denominator);
      case "divide": return rational(left.numerator * right.denominator, left.denominator * right.numerator);
      default: return failed("invalid_calculation");
    }
  }
  return {
    resolve(value: unknown, itemPointer: string | null = null, numeric = false): string | number | CalculationFailure {
      // The static tree is limited before stringification as imported JSON need not have passed the server.
      const seen = new Set<object>();
      let forbiddenLiteral = false;
      const literals = calculationSpec.literal_arguments as Readonly<Record<string, Readonly<Record<string, readonly number[]>>>>;
      function bounded(node: unknown, depth: number, count: { value: number }): boolean {
        if (++count.value > limits.maxCalls * 8 || depth > limits.maxDepth * 2 + 4) return false;
        if (!isRecord(node) && !Array.isArray(node)) return true;
        if (seen.has(node)) return false;
        seen.add(node);
        if (isFunctionCall(node) && definitions.has(node.call) && isRecord(node.args)) {
          for (const [name, argument] of Object.entries(node.args)) {
            if (!isDataBinding(argument) && !isFunctionCall(argument)
              && (typeof argument !== "number" || !literals[node.call]?.[name]?.includes(argument))) forbiddenLiteral = true;
          }
        }
        const okay = Object.values(node).every(child => bounded(child, depth + 1, count));
        seen.delete(node);
        return okay;
      }
      if (!bounded(value, 0, { value: 0 })) return { kind: "calculation-error", code: "calculation_budget" };
      // Inspect every branch before an unfinished draft can short-circuit evaluation.
      if (forbiddenLiteral) return { kind: "calculation-error", code: "invalid_calculation" };
      const key = JSON.stringify([itemPointer, value]);
      let result = cache.get(key);
      if (!result) {
        result = evaluate(value, itemPointer, 0);
        cache.set(key, result);
      }
      if (!result.ok) return result.error;
      if (typeof result.value === "string") return result.value;
      return numeric ? Number(result.value.numerator) / Number(result.value.denominator) : displayRational(result.value);
    },
  };
}
