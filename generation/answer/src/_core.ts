// Thin synchronous loader and callback bridge for the Rust WASM Answer compiler core.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { validateHostActionPayload, type HostAction } from '@littlepress/contracts';
import * as wasm from '../wasm/littlepress_answer_wasm.js';
import { codeTokens } from './highlight.js';
import type { CheckSession, ScriptCheck } from './scripts.js';

let core: typeof wasm | null = null;
let poisoned = false;

/** The Rust core itself failed (a panic, not bad input). The module is unusable afterwards. */
export class AnswerCoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnswerCoreError';
  }
}

/** V8 reports exhausted native stack from deep WASM recursion as a `RangeError`, not a trap. */
function isStackOverflow(error: unknown): boolean {
  return error instanceof RangeError && /call stack/i.test(error.message);
}

/** Turns a WASM trap or a stack overflow into `AnswerCoreError` and poisons the module. */
export function coreCrash(error: unknown): unknown {
  if (error instanceof WebAssembly.RuntimeError || isStackOverflow(error)) {
    const reason = (error as Error).message;
    // A trap leaves the WASM instance in an undefined state (shadow stack not unwound), and
    // wasm-bindgen's `initSync` will not re-instantiate, so fail every later call fast.
    poisoned = true;
    let detail = '';
    try {
      detail = wasm.takeLastPanic() ?? '';
    } catch {
      // instance already unusable
    }
    return new AnswerCoreError(`answer core panicked: ${detail || reason}`);
  }
  return error;
}

function guardModule(mod: typeof wasm): typeof wasm {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(mod)) {
    const value = (mod as unknown as Record<string, unknown>)[key];
    if (typeof value !== 'function' || key === 'initSync' || key === 'default' || key === 'AnswerStream') {
      out[key] = value;
      continue;
    }
    const fn = value as (...args: unknown[]) => unknown;
    out[key] = (...args: unknown[]) => {
      try {
        return fn(...args);
      } catch (error) {
        throw coreCrash(error);
      }
    };
  }
  return out as unknown as typeof wasm;
}

function resolveWasmPath(): string {
  const envPath = (process.env.LITTLEPRESS_ANSWER_WASM_PATH ?? '').trim();
  const candidates = [
    ...(envPath ? [envPath] : []),
    fileURLToPath(new URL('../wasm/littlepress_answer_wasm_bg.wasm', import.meta.url)),
    fileURLToPath(new URL('../assets/answer-core/littlepress_answer_wasm_bg.wasm', import.meta.url)),
    fileURLToPath(new URL('./wasm/littlepress_answer_wasm_bg.wasm', import.meta.url)),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`littlepress_answer_wasm_bg.wasm not found; checked: ${candidates.join(', ')}`);
}

export function wasmCore(): typeof wasm {
  if (poisoned) {
    throw new AnswerCoreError('answer core is unusable after a previous panic; restart the process');
  }
  if (!core) {
    const bytes = readFileSync(resolveWasmPath());
    wasm.initSync({ module: new WebAssembly.Module(bytes) });
    core = guardModule(wasm);
  }
  return core;
}

const MAY_HAVE_SCRIPT_RE = /<(?:script-block|svg)/i;

export function mayHaveScript(text: string): boolean {
  return MAY_HAVE_SCRIPT_RE.test(text);
}

function hasNonFinite(value: unknown): boolean {
  if (typeof value === 'number') return !Number.isFinite(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (hasNonFinite(value[i])) return true;
    }
    return false;
  }
  if (value !== null && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      if (hasNonFinite(v)) return true;
    }
  }
  return false;
}

export function sanitizeJson(value: unknown): unknown {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : { __lp_non_finite__: true };
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeJson);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = sanitizeJson(v);
    }
    return out;
  }
  return value;
}

/**
 * JSON for the Rust core. `JSON.stringify` writes a lone surrogate as a `\udXXX` escape, which the core's
 * parser refuses, so each one becomes U+FFFD: the Python face and plain string arguments do the same.
 */
export function dumpCoreJson(value: unknown): string {
  const encoded = JSON.stringify(value);
  if (!encoded.includes('\\ud')) return encoded;
  return encoded.replace(/\\(?:ud[0-9a-f]{3}|.)/g, (escape) => (escape.length > 2 ? '\ufffd' : escape));
}

export function stringifySanitizedJson(value: unknown): string {
  return dumpCoreJson(hasNonFinite(value) ? sanitizeJson(value) : value);
}

const HIGHLIGHT_CACHE_MAX = 256;
const highlightCache = new Map<string, string | null>();

export function highlightCallback(code: string, language: string): string | null {
  const key = `${language}\0${code}`;
  const cached = highlightCache.get(key);
  if (cached !== undefined) return cached;
  const tokens = codeTokens(code, language);
  const encoded = tokens ? JSON.stringify(tokens) : null;
  if (highlightCache.size >= HIGHLIGHT_CACHE_MAX) {
    const oldest = highlightCache.keys().next().value;
    if (oldest !== undefined) highlightCache.delete(oldest);
  }
  highlightCache.set(key, encoded);
  return encoded;
}

const AJV_RULES: [RegExp, string][] = [
  [/^must have required property/, 'required'],
  [/^must NOT have additional properties/, 'additionalProperties'],
  [/^must NOT have unevaluated properties/, 'unevaluatedProperties'],
  [/^must NOT have unevaluated items/, 'unevaluatedItems'],
  [/^must be equal to one of the allowed values/, 'enum'],
  [/^must be equal to constant/, 'const'],
  [/^must be >= /, 'minimum'],
  [/^must be > /, 'exclusiveMinimum'],
  [/^must be <= /, 'maximum'],
  [/^must be < /, 'exclusiveMaximum'],
  [/^must be multiple of/, 'multipleOf'],
  [/^must NOT have more than \d+ characters/, 'maxLength'],
  [/^must NOT have fewer than \d+ characters/, 'minLength'],
  [/^must NOT have more than \d+ items/, 'maxItems'],
  [/^must NOT have fewer than \d+ items/, 'minItems'],
  [/^must NOT have more than \d+ properties/, 'maxProperties'],
  [/^must NOT have fewer than \d+ properties/, 'minProperties'],
  [/^must NOT have duplicate items/, 'uniqueItems'],
  [/^must match pattern/, 'pattern'],
  [/^must match format/, 'format'],
  [/^must match exactly one schema in oneOf/, 'oneOf'],
  [/^must match a schema in anyOf/, 'anyOf'],
  [/^must NOT be valid/, 'not'],
  [/^must match "(then|else)" schema/, 'if'],
  [/^must contain/, 'contains'],
  [/^property name must be valid/, 'propertyNames'],
  [/^must have propert(y|ies) .* when property/, 'dependentRequired'],
  [/^must be (string|number|integer|boolean|null|object|array)(,|$)/, 'type'],
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ajvRule(message: string): string {
  return AJV_RULES.find(([pattern]) => pattern.test(message))?.[1] ?? message;
}

function pointerParts(path: string): (string | number)[] {
  if (path === '<root>' || path === '') return [];
  return path.slice(1).split('/').map((part) => {
    const token = part.replaceAll('~1', '/').replaceAll('~0', '~');
    return /^(0|[1-9][0-9]*)$/.test(token) ? Number(token) : token;
  });
}

function comparePaths(left: (string | number)[], right: (string | number)[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === b) continue;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a) < String(b) ? -1 : 1;
  }
  return left.length - right.length;
}

function ruleOrder(schema: Record<string, unknown>, parts: (string | number)[], rule: string): number {
  let current: unknown = schema;
  for (const part of parts) {
    if (!isRecord(current)) break;
    if (typeof part === 'string' && isRecord(current.properties) && Object.hasOwn(current.properties, part)) {
      current = current.properties[part];
    } else if (typeof part === 'number' && isRecord(current.items)) {
      current = current.items;
    } else if (isRecord(current.additionalProperties)) {
      current = current.additionalProperties;
    } else {
      break;
    }
  }
  const keys = isRecord(current) ? Object.keys(current) : [];
  const index = keys.indexOf(rule);
  return index === -1 ? keys.length : index;
}

export function validatePayloadCallback(schemaJson: string, payloadJson: string): string | null {
  const schema = JSON.parse(schemaJson) as Record<string, unknown>;
  const payload = JSON.parse(payloadJson) as Record<string, unknown>;
  const issues = validateHostActionPayload({ payload_schema: schema } as unknown as HostAction, payload);
  if (!issues.length) return null;
  if (issues.some((issue) => issue.code === 'invalid_payload_schema')) return 'payload';
  const ranked = issues.map((issue) => {
    const parts = pointerParts(issue.path);
    const rule = ajvRule(issue.message);
    return { parts, rule, order: ruleOrder(schema, parts, rule) };
  });
  ranked.sort((left, right) => comparePaths(left.parts, right.parts) || left.order - right.order);
  return `payload: ${ranked[0].rule}`;
}

export async function compileWithLazyScripts(
  text: string,
  final: boolean,
  session: CheckSession | undefined,
  compileOnce: (scriptCb: ((program: string) => string) | null) => string,
): Promise<string> {
  if (!MAY_HAVE_SCRIPT_RE.test(text) || !session) {
    return compileOnce(null);
  }
  const verdicts = await prefetchScriptVerdicts(text, final, session);
  for (let round = 0; round < 32; round += 1) {
    const missing: string[] = [];
    const missingSet = new Set<string>();
    const cb = (program: string): string => {
      const result = verdicts.get(program);
      if (result === undefined) {
        if (!missingSet.has(program)) {
          missingSet.add(program);
          missing.push(program);
        }
        return JSON.stringify({ status: 'unavailable', compiled_base64: null, runtime: null, code: 'DEFERRED' });
      }
      return JSON.stringify({
        status: result.status,
        compiled_base64: result.compiled !== undefined ? Buffer.from(result.compiled).toString('base64') : null,
        runtime: result.runtime ?? null,
        code: result.code ?? '',
      });
    };
    const raw = compileOnce(cb);
    if (missing.length === 0) return raw;
    await session.prefetch(missing);
    for (const program of missing) {
      verdicts.set(program, await session.check(program));
    }
  }
  return compileOnce((program: string) => {
    const result = verdicts.get(program) ?? { status: 'unavailable' as const, code: 'NOT_INSTALLED' };
    return JSON.stringify({
      status: result.status,
      compiled_base64: result.compiled !== undefined ? Buffer.from(result.compiled).toString('base64') : null,
      runtime: result.runtime ?? null,
      code: result.code ?? '',
    });
  });
}

export async function prefetchScriptVerdicts(
  text: string,
  final: boolean,
  session: CheckSession,
): Promise<Map<string, ScriptCheck>> {
  const verdicts = new Map<string, ScriptCheck>();
  if (!MAY_HAVE_SCRIPT_RE.test(text)) return verdicts;
  const programs = wasmCore().extractScriptPrograms(text, final);
  if (programs.length === 0) return verdicts;
  await session.prefetch(programs);
  for (const program of programs) {
    verdicts.set(program, await session.check(program));
  }
  return verdicts;
}

export function parseCoreError(error: unknown): { code: string; path: string; message: string } {
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw);
    if (isRecord(parsed)) {
      return {
        code: String(parsed.code ?? ''),
        path: String(parsed.path ?? ''),
        message: String(parsed.message ?? raw),
      };
    }
  } catch {
    // plain message
  }
  return { code: '', path: '', message: raw };
}
