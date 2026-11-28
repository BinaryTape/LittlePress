import type { JsonObject } from "./contracts.js";
import { calculationFunctionsV1 } from "./generated/calculationFunctions.js";

export { calculationFunctionsV1 };

export const LOCAL_CALCULATION_CAPABILITY = calculationFunctionsV1.capability;
export const CALCULATION_FUNCTION_CATALOG_ID = calculationFunctionsV1.catalog.id;

export type CalculationValueType = "integer-source" | "integer" | "rational" | "currency" | "string";
export type CalculationFunctionCall = { call: string; args: Record<string, CalculationArgument> };
export type CalculationArgument = string | number | { path: string } | CalculationFunctionCall;
export type CalculationIssue = { code: string; path: string; message: string };

export class CalculationContractError extends Error {
  constructor(readonly code: string, readonly path: string, message: string) {
    super(message);
    this.name = "CalculationContractError";
  }
}

const DECIMAL_INTEGER = /^[+-]?[0-9]+$/u;
const MAX_SAFE_INTEGER = BigInt(calculationFunctionsV1.limits.max_safe_integer);
type FunctionDefinition = (typeof calculationFunctionsV1.functions)[number];
const functions = new Map<string, FunctionDefinition>(calculationFunctionsV1.functions.map((entry) => [entry.name, entry]));
const currencies = new Set<string>(Object.keys(calculationFunctionsV1.currencies));

function fail(code: string, path: string, message: string): never {
  throw new CalculationContractError(code, path, message);
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIntegerText(value: string): boolean {
  return value.length <= 512 && DECIMAL_INTEGER.test(value);
}

function isSafeIntegerText(value: string): boolean {
  if (!isIntegerText(value)) return false;
  const integer = BigInt(value);
  return integer >= -MAX_SAFE_INTEGER && integer <= MAX_SAFE_INTEGER;
}

function acceptsType(expected: CalculationValueType, actual: CalculationValueType): boolean {
  if (expected === actual) return true;
  if (expected === "integer-source") return actual === "integer";
  if (expected === "rational") return actual === "integer";
  return false;
}

export function calculationFunctionDefinition(name: string): FunctionDefinition | undefined {
  return functions.get(name);
}

export function calculationFunctionCatalog(): typeof calculationFunctionsV1 {
  return structuredClone(calculationFunctionsV1);
}

/** Validate one already-resolved data value against a catalog argument type. */
export function calculationValueAccepts(type: CalculationValueType, value: unknown, editable = false): boolean {
  if (type === "integer-source") {
    return Number.isSafeInteger(value) || (typeof value === "string" && (editable || isSafeIntegerText(value)));
  }
  if (type === "integer" || type === "rational") return Number.isSafeInteger(value);
  if (type === "currency") return typeof value === "string" && currencies.has(value);
  return typeof value === "string";
}

export class CalculationRuntimeError extends Error {
  readonly dependencies: ReadonlySet<string>;

  constructor(readonly code: string, message: string, dependencies: Iterable<string> = []) {
    super(message);
    this.name = "CalculationRuntimeError";
    this.dependencies = new Set(dependencies);
  }
}

type Rational = { numerator: bigint; denominator: bigint };
type Evaluated = { value: Rational | string; dependencies: Set<string> };

const ZERO: Rational = { numerator: 0n, denominator: 1n };
const abs = (value: bigint): bigint => value < 0n ? -value : value;
function gcd(left: bigint, right: bigint): bigint {
  let a = abs(left), b = abs(right);
  while (b !== 0n) [a, b] = [b, a % b];
  return a || 1n;
}
function rational(numerator: bigint, denominator = 1n, dependencies: Iterable<string> = []): Rational {
  if (denominator === 0n) throw new CalculationRuntimeError("division_by_zero", "Calculation cannot divide by zero.", dependencies);
  const sign = denominator < 0n ? -1n : 1n;
  const divisor = gcd(numerator, denominator);
  const value = { numerator: sign * numerator / divisor, denominator: abs(denominator) / divisor };
  if (abs(value.numerator) > MAX_SAFE_INTEGER || value.denominator > MAX_SAFE_INTEGER) {
    throw new CalculationRuntimeError("calculation_overflow", "Calculation rational exceeds the safe range.", dependencies);
  }
  return value;
}
function dependencies(...values: Evaluated[]): Set<string> {
  return new Set(values.flatMap((value) => [...value.dependencies]));
}
function requireRational(value: Evaluated, label: string): Rational {
  if (typeof value.value === "string") {
    throw new CalculationRuntimeError("calculation_type", `${label} must be a rational number.`, value.dependencies);
  }
  return value.value;
}
function roundRational(value: Rational): bigint {
  const sign = value.numerator < 0n ? -1n : 1n;
  const magnitude = abs(value.numerator);
  const quotient = magnitude / value.denominator;
  const remainder = magnitude % value.denominator;
  return sign * (quotient + (remainder * 2n >= value.denominator ? 1n : 0n));
}
function parseIntegerRuntime(value: Evaluated): Rational {
  if (typeof value.value !== "string") {
    const source = requireRational(value, "parseInteger source");
    if (source.denominator !== 1n) {
      throw new CalculationRuntimeError("calculation_type", "parseInteger requires an integer.", value.dependencies);
    }
    return source;
  }
  if (!isIntegerText(value.value)) {
    throw new CalculationRuntimeError(
      "invalid_integer",
      "parseInteger requires 1-512 ASCII decimal digits with an optional sign and no whitespace, fraction, or exponent.",
      value.dependencies,
    );
  }
  const integer = BigInt(value.value);
  if (integer < -MAX_SAFE_INTEGER || integer > MAX_SAFE_INTEGER) {
    throw new CalculationRuntimeError("calculation_overflow", "Calculation integer exceeds the safe range.", value.dependencies);
  }
  return rational(integer, 1n, value.dependencies);
}

/** Exact conformance evaluator for a validated local-calculation-v1 FunctionCall. */
export function evaluateCalculationFunctionCall(
  call: CalculationFunctionCall,
  resolveBinding: (pointer: string) => unknown,
): number | string | { numerator: bigint; denominator: bigint } {
  let calls = 0;
  const evaluate = (value: CalculationArgument): Evaluated => {
    if (typeof value === "number") {
      if (!Number.isSafeInteger(value)) throw new CalculationRuntimeError("calculation_type", "Calculation numbers must be safe integers.");
      return { value: rational(BigInt(value)), dependencies: new Set() };
    }
    if (typeof value === "string") return { value, dependencies: new Set() };
    if (isRecord(value) && "path" in value && typeof value.path === "string" && !Object.hasOwn(value, "call")) {
      const pointer = value.path;
      if (pointer !== "/data" && !pointer.startsWith("/data/")) {
        throw new CalculationRuntimeError("invalid_binding", "Calculation paths must read /data.");
      }
      const source = resolveBinding(pointer);
      const dependency = new Set([pointer]);
      if (typeof source === "string") return { value: source, dependencies: dependency };
      if (!Number.isSafeInteger(source)) {
        throw new CalculationRuntimeError("calculation_type", "A calculation binding has the wrong type.", dependency);
      }
      return { value: rational(BigInt(source as number), 1n, dependency), dependencies: dependency };
    }
    if (!isRecord(value) || !("call" in value) || typeof value.call !== "string" || !("args" in value) || !isRecord(value.args)) {
      throw new CalculationRuntimeError("calculation_type", "Calculation operands have invalid types.");
    }
    const functionCall = value as CalculationFunctionCall;
    if (++calls > calculationFunctionsV1.limits.max_calls_per_evaluation) {
      throw new CalculationRuntimeError("calculation_budget", `Calculation exceeds ${calculationFunctionsV1.limits.max_calls_per_evaluation} calls.`);
    }
    const args = functionCall.args;
    if (functionCall.call === "parseInteger") {
      const input = evaluate(args.value!);
      return { value: parseIntegerRuntime(input), dependencies: input.dependencies };
    }
    if (functionCall.call === "formatMoney") {
      const minor = evaluate(args.minor!);
      const currency = evaluate(args.currency!);
      const deps = dependencies(minor, currency);
      if (currency.value !== "CNY") {
        throw new CalculationRuntimeError("unsupported_currency", "formatMoney currently accepts only CNY.", currency.dependencies);
      }
      const rounded = roundRational(requireRational(minor, "formatMoney.minor"));
      const sign = rounded < 0n ? "-" : "";
      const amount = abs(rounded);
      return { value: `CNY ${sign}${amount / 100n}.${String(amount % 100n).padStart(2, "0")}`, dependencies: deps };
    }
    const leftName = functionCall.call === "roundMinor" ? "value" : "left";
    const left = evaluate(args[leftName]!);
    if (functionCall.call === "roundMinor") {
      const rounded = roundRational(requireRational(left, "roundMinor.value"));
      return { value: rational(rounded, 1n, left.dependencies), dependencies: left.dependencies };
    }
    const right = evaluate(args.right!);
    const deps = dependencies(left, right);
    const a = requireRational(left, `${functionCall.call}.left`);
    const b = requireRational(right, `${functionCall.call}.right`);
    let result: Rational;
    if (functionCall.call === "add") result = rational(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator, deps);
    else if (functionCall.call === "subtract") result = rational(a.numerator * b.denominator - b.numerator * a.denominator, a.denominator * b.denominator, deps);
    else if (functionCall.call === "multiply") result = rational(a.numerator * b.numerator, a.denominator * b.denominator, deps);
    else if (functionCall.call === "divide") {
      if (b.numerator === ZERO.numerator) {
        throw new CalculationRuntimeError("division_by_zero", "Calculation division by zero is not allowed.", right.dependencies);
      }
      result = rational(a.numerator * b.denominator, a.denominator * b.numerator, deps);
    } else throw new CalculationRuntimeError("unknown_function", `Calculation function ${JSON.stringify(functionCall.call)} is not supported.`, deps);
    return { value: result, dependencies: deps };
  };
  const evaluated = evaluate(call);
  if (typeof evaluated.value === "string") return evaluated.value;
  if (evaluated.value.denominator === 1n) return Number(evaluated.value.numerator);
  return evaluated.value;
}

function bindingTypeAccepted(type: CalculationValueType, value: unknown, editable = false): boolean {
  return calculationValueAccepts(type, value, editable);
}

export type CheckedCalculation = { type: CalculationValueType; depth: number; calls: number };

/** Validate one nested FunctionCall from SurfaceIR against the same generated catalog. */
export function checkCalculationFunctionCall(
  value: unknown,
  path: string,
  resolveBinding: (pointer: string) => unknown,
  editablePaths: ReadonlySet<string> = new Set(),
): CheckedCalculation {
  if (!isRecord(value) || typeof value.call !== "string") {
    return fail("calculation_type", path, "Expected a calculation FunctionCall object.");
  }
  const unknownFields = Object.keys(value).filter((key) => key !== "call" && key !== "args");
  if (unknownFields.length) {
    return fail("invalid_function_arguments", path, `FunctionCall has unsupported fields: ${unknownFields.sort().join(", ")}.`);
  }
  const definition = functions.get(value.call);
  if (!definition) {
    return fail("unknown_function", `${path}/call`, `Calculation function ${JSON.stringify(value.call)} is not supported.`);
  }
  if (!isRecord(value.args)) return fail("invalid_function_arguments", `${path}/args`, "FunctionCall args must be an object.");
  const expectedNames = Object.keys(definition.arguments).sort();
  const actualNames = Object.keys(value.args).sort();
  if (expectedNames.length !== actualNames.length || expectedNames.some((name, index) => name !== actualNames[index])) {
    return fail("invalid_function_arguments", `${path}/args`, `Function ${value.call} requires exactly: ${expectedNames.join(", ")}.`);
  }
  let depth = 1;
  let calls = 1;
  for (const [name, expected] of Object.entries(definition.arguments) as [string, CalculationValueType][]) {
    const argument = value.args[name];
    const argumentPath = `${path}/args/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`;
    if (isRecord(argument) && typeof argument.call === "string") {
      const nested = checkCalculationFunctionCall(argument, argumentPath, resolveBinding, editablePaths);
      if (!acceptsType(expected, nested.type)) {
        return fail("calculation_type", argumentPath, `Expected ${expected}, but nested ${argument.call} returns ${nested.type}.`);
      }
      depth = Math.max(depth, nested.depth + 1);
      calls += nested.calls;
      continue;
    }
    if (isRecord(argument) && Object.keys(argument).length === 1 && typeof argument.path === "string") {
      if (argument.path !== "/data" && !argument.path.startsWith("/data/")) {
        return fail("invalid_binding", argumentPath, "Calculation paths must read /data.");
      }
      const resolved = resolveBinding(argument.path);
      const editable = editablePaths.has(argument.path);
      if (expected === "integer-source" && typeof resolved === "string" && !editable) {
        if (!isIntegerText(resolved)) {
          return fail("invalid_integer", argumentPath, "parseInteger requires 1-512 ASCII decimal digits with an optional sign and no whitespace, fraction, or exponent.");
        }
        if (!isSafeIntegerText(resolved)) {
          return fail("calculation_overflow", argumentPath, "Calculation integer exceeds the safe range.");
        }
      }
      if (!bindingTypeAccepted(expected, resolved, editable)) {
        return fail("calculation_type", argumentPath, `The bound value is not accepted as ${expected}.`);
      }
      continue;
    }
    const literals = calculationFunctionsV1.literal_arguments as Readonly<Record<string, Readonly<Record<string, readonly number[]>>>>;
    if (typeof argument !== "number" || !literals[value.call]?.[name]?.includes(argument)) {
      return fail("invalid_function_arguments", argumentPath, "Calculation operands must bind Host data; only divide.right accepts the technical literals 100 and 10000.");
    }
    if (!bindingTypeAccepted(expected, argument)) {
      return fail("calculation_type", argumentPath, `The literal value is not accepted as ${expected}.`);
    }
  }
  if (value.call === "divide") {
    try {
      evaluateCalculationFunctionCall(
        { call: "divide", args: { left: 1, right: value.args.right as CalculationArgument } },
        resolveBinding,
      );
    } catch (error) {
      const editableFailure = error instanceof CalculationRuntimeError
        && error.dependencies.size > 0
        && [...error.dependencies].every((dependency) => editablePaths.has(dependency));
      if (error instanceof CalculationRuntimeError && !editableFailure) {
        return fail(error.code, `${path}/args/right`, error.message);
      }
      if (!(error instanceof CalculationRuntimeError)) throw error;
    }
  }
  if (depth > calculationFunctionsV1.limits.max_depth) {
    return fail("calculation_budget", path, `Calculation nesting may be at most ${calculationFunctionsV1.limits.max_depth} calls deep.`);
  }
  if (calls > calculationFunctionsV1.limits.max_calls_per_evaluation) {
    return fail("calculation_budget", path, `A calculation may call at most ${calculationFunctionsV1.limits.max_calls_per_evaluation} functions per evaluation.`);
  }
  return { type: definition.return_type as CalculationValueType, depth, calls };
}
