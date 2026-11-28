import { parseSync, rawTransferSupported, visitorKeys, type Node, type ParserOptions } from "oxc-parser";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten";
import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { performance } from "node:perf_hooks";
import { channel } from "node:diagnostics_channel";
import { endianness } from "node:os";
import { scanSourceAdmission } from "./source-budget.js";
import { AEGIS_TARGET, AEGIS_CHECK_SOURCE_BYTES, sourceIdentity, type AegisCheckPhase, type AegisCheckOptions, type AegisCheckResult, type AegisCheckDiagnostic } from "./types.js";
export { AEGIS_CHECK_SOURCE_BYTES } from "./types.js";
import { AegisRuntimeError, parseAegisEnvelope, parseAegisFrame, PROGRAM_RUNTIME_LIMITS } from "@littlepress/ui-foundation-contracts/aegis-runtime";

let engineModule: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
// Internal opt-in observations; no additional public result fields or program configuration.
const astProfile = channel("littlepress.aegis.ast-profile");
const AST_NODES = 100_000;
// Pinned Oxc 0.154.0 implements eager raw but omits its option from ParserOptions.
// Keep this adaptation narrow; experimentalLazy has a different AST and is never selected.
type EagerParserOptions = ParserOptions & { experimentalRawTransfer?: true };
function eagerRawSupported(): boolean {
  const [major, minor] = process.versions.node.split(".").map(Number);
  return (major > 22 || major === 22 && minor >= 12)
    && ["x64", "arm64", "ppc64", "s390x", "riscv64", "loong64", "mips64el"].includes(process.arch)
    && endianness() === "LE" && rawTransferSupported();
}
const methods = new Set(["ready", "onState", "onInput", "present", "setOutput", "invoke", "openUrl"]);
// Fixed QuickJS 0.32.0 globals, not the Node process's globals or program configuration.
const globals = new Set(("lp globalThis Error EvalError RangeError ReferenceError SyntaxError TypeError URIError InternalError AggregateError " +
  "Array Object Function Iterator parseInt parseFloat isNaN isFinite decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape " +
  "Infinity NaN undefined eval Number Boolean String Math Reflect Symbol BigInt Date RegExp JSON Proxy Map Set WeakMap WeakSet " +
  "ArrayBuffer SharedArrayBuffer Uint8ClampedArray Int8Array Uint8Array Int16Array Uint16Array Int32Array Uint32Array " +
  "BigInt64Array BigUint64Array Float16Array Float32Array Float64Array DataView Promise WeakRef FinalizationRegistry").split(" "));

type Entry = { node: Node; parent?: Node; key?: string; scope: Scope };
type Scope = { parent?: Scope; functionScope: boolean; argumentsBinding?: boolean; strict?: boolean; bindings: Set<string>; maybeBindings?: Set<string> };
function pushChildren(stack: Entry[], node: Node, scope: Scope): void {
  const keys = visitorKeys[node.type] ?? [];
  // Reverse both dimensions so popping preserves the original visitor-key/array order.
  for (let k = keys.length - 1; k >= 0; k--) {
    const key = keys[k];
    const value = (node as unknown as Record<string, unknown>)[key];
    const childScope = node.type === "SwitchStatement" && key === "discriminant" ? scope.parent! : scope;
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) {
        const child = value[i];
        if (child && typeof child === "object" && "type" in child) stack.push({ node: child as Node, parent: node, key, scope: childScope });
      }
    } else if (value && typeof value === "object" && "type" in value) {
      stack.push({ node: value as Node, parent: node, key, scope: childScope });
    }
  }
}
function isFunction(node: Node): boolean {
  return node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression";
}
function createsScope(node: Node): boolean {
  switch (node.type) {
    case "BlockStatement": case "CatchClause": case "ForStatement": case "ForInStatement": case "ForOfStatement":
    case "SwitchStatement": case "ClassDeclaration": case "ClassExpression": case "StaticBlock": return true;
    default: return false;
  }
}
function hasUseStrict(node: Node): boolean {
  const body = node.type === "Program" ? node.body
    : (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") && node.body?.type === "BlockStatement" ? node.body.body : [];
  for (const statement of body) {
    if (statement.type !== "ExpressionStatement" || typeof statement.directive !== "string") return false;
    if (statement.directive === "use strict") return true;
  }
  return false;
}
function pattern(node: Node, scope: Scope, bindings: WeakSet<Node>): void {
  const stack = [node];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.type === "Identifier") { bindings.add(n); scope.bindings.add(n.name); }
    else if (n.type === "RestElement") stack.push(n.argument);
    else if (n.type === "AssignmentPattern") stack.push(n.left);
    else if (n.type === "ArrayPattern") { for (const item of n.elements) if (item) stack.push(item); }
    else if (n.type === "ObjectPattern") for (const p of n.properties) stack.push(p.type === "RestElement" ? p.argument : p.value);
  }
}
function reference(entry: Entry, bindings: WeakSet<Node>): boolean {
  const { node, parent, key } = entry;
  if (bindings.has(node)) return false;
  if (!parent) return true;
  // A shorthand reads its value edge; the key edge must not report that read twice.
  if (parent.type === "Property" && parent.shorthand) return key === "value";
  if ((parent.type === "MemberExpression" || parent.type === "Property" || parent.type === "MethodDefinition" || parent.type === "PropertyDefinition")
    && (key === "key" || key === "property") && !parent.computed) return false;
  if (parent.type === "LabeledStatement" && key === "label") return false;
  if (parent.type === "BreakStatement" || parent.type === "ContinueStatement" || parent.type === "MetaProperty") return false;
  return true;
}
function bound(scope: Scope, name: string): boolean {
  for (let s: Scope | undefined = scope; s; s = s.parent) if (s.bindings.has(name) || s.maybeBindings?.has(name)) return true;
  return name === "arguments" && hasFunction(scope);
}
function hasFunction(scope: Scope): boolean {
  for (let s: Scope | undefined = scope; s; s = s.parent) if (s.argumentsBinding) return true;
  return false;
}
function propertyName(node: Node, computed: boolean): string | undefined {
  if (!computed && node.type === "Identifier") return node.name;
  if (node.type === "Literal" && (typeof node.value === "string" || typeof node.value === "number")) return String(node.value);
  return undefined;
}
type ApiRoot = "lp" | "globalThis" | undefined;
function root(node: Node, scope: Scope, cache: WeakMap<Node, ApiRoot>): ApiRoot {
  const chain: Extract<Node, { type: "MemberExpression" }>[] = [];
  while (!cache.has(node) && node.type === "MemberExpression") { chain.push(node); node = node.object; }
  let value: ApiRoot = cache.has(node) ? cache.get(node)
    : node.type === "Identifier" && (node.name === "lp" || node.name === "globalThis") && !bound(scope, node.name) ? node.name : undefined;
  cache.set(node, value);
  for (const n of chain.reverse()) {
    const name = propertyName(n.property, n.computed);
    value = value === "globalThis" && (name === "lp" || name === "globalThis") ? name : undefined;
    cache.set(n, value);
  }
  return value;
}

type Literal = { known: true; value: unknown } | { known: false; reason?: "depth" };
/** Interpret data syntax only. No eval, getters, identifiers, calls or user functions. */
function literal(node: Node | undefined, depth = 0): Literal {
  if (!node) return { known: false };
  if (depth > PROGRAM_RUNTIME_LIMITS.container_depth) return { known: false, reason: "depth" };
  if (node.type === "Literal" && !('regex' in node) && !('bigint' in node)) return { known: true, value: node.value };
  if (node.type === "UnaryExpression" && (node.operator === "-" || node.operator === "+")) {
    const v = literal(node.argument, depth + 1);
    if (v.known && typeof v.value === "number") return { known: true, value: node.operator === "-" ? -v.value : v.value };
  }
  if (node.type === "ArrayExpression") {
    const values: unknown[] = [];
    for (const item of node.elements) {
      const v = literal(item ?? undefined, depth + 1);
      if (!v.known) return v;
      values.push(v.value);
    }
    return { known: true, value: values };
  }
  if (node.type === "ObjectExpression") {
    const values: Record<string, unknown> = Object.create(null);
    for (const p of node.properties) {
      if (p.type !== "Property" || p.kind !== "init" || p.method) return { known: false };
      const key = propertyName(p.key, p.computed), v = literal(p.value, depth + 1);
      if (!v.known) return v;
      if (key === undefined || key === "__proto__") return { known: false };
      values[key] = v.value;
    }
    return { known: true, value: values };
  }
  return { known: false };
}
function fieldNode(node: Node, path: string): Node {
  for (const part of path.split("/").slice(1)) {
    if (node.type === "ObjectExpression") {
      const p = [...node.properties].reverse().find(p => p.type === "Property" && propertyName(p.key, p.computed) === part);
      if (!p || p.type !== "Property") break;
      node = p.value;
    } else if (node.type === "ArrayExpression" && node.elements[Number(part)]) node = node.elements[Number(part)]!;
    else break;
  }
  return node;
}

/** Check global-script JavaScript without executing any part of the supplied program. */
export async function inspectAegisProgram(source: string, options: AegisCheckOptions = {}): Promise<AegisCheckResult> {
  const start = performance.now();
  const profile = astProfile.hasSubscribers ? { parseSyncMs: null as number | null, parseErrorsMs: null as number | null,
    programMs: null as number | null, scopeMs: null as number | null, nodeCount: 0, ruleEntries: 0,
    parserMode: "json" as "json" | "raw" | "json-fallback", rawAttempts: 0, fallbackReason: null as string | null,
    fallbackMs: 0 } : undefined;
  let stage = start;
  const timings: AegisCheckResult["timings"] = { sourceMs: null, parseMs: null, astMs: null, rulesMs: null, engineLoadMs: null, compileMs: null, totalMs: 0,
    runtimeMs: null, contextMs: null, evalMs: null, disposeMs: null };
  let identity: ReturnType<typeof sourceIdentity> = { sourceHash: null, sourceBytes: null };
  const target = options.target ?? AEGIS_TARGET;
  const checkpoint = (next: Parameters<NonNullable<AegisCheckOptions["onProgress"]>>[0]["stage"]) =>
    options.onProgress?.({ timings: { ...timings, totalMs: performance.now() - start }, stage: next });
  const diagnostics: AegisCheckDiagnostic[] = [], checked: AegisCheckDiagnostic[] = [], unchecked: AegisCheckDiagnostic[] = [];
  const lines = [0];
  const at = (offset: number) => {
    let lo = 0, hi = lines.length;
    while (lo + 1 < hi) { const mid = (lo + hi) >>> 1; if (lines[mid] <= offset) lo = mid; else hi = mid; }
    return { line: lo + 1, column: offset - lines[lo] + 1 };
  };
  const clean = (text: string, max: number) => text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);
  const add = (list: AegisCheckDiagnostic[], phase: AegisCheckPhase, code: string, offset: number, message: string, extra: { hint?: string; path?: string; position?: { line: number; column: number } } = {}) =>
    list.length < 100 && list.push({ phase, code, ...(extra.position ?? at(offset)), message: clean(message, 512), ...(extra.hint ? { hint: clean(extra.hint, 256) } : {}), ...(extra.path !== undefined ? { path: clean(extra.path, 256) } : {}) });
  const done = (): AegisCheckResult => {
    if (timings.sourceMs === null) timings.sourceMs = performance.now() - start;
    timings.totalMs = performance.now() - start;
    if (profile) astProfile.publish({ ...profile, sourceHash: identity.sourceHash, rulesMs: timings.rulesMs,
      status: diagnostics.length ? "invalid" : unchecked.length ? "unchecked" : "ok" });
    return { status: diagnostics.length ? "invalid" : unchecked.length ? "unchecked" : "ok", ...identity, target, diagnostics, checked, unchecked, timings };
  };
  if (Object.entries(AEGIS_TARGET).some(([key, value]) => (target as unknown as Record<string, unknown>)[key] !== value)) {
    identity = sourceIdentity(source);
    add(unchecked, "source", "TARGET_UNSUPPORTED", 0, "Only aegis-quickjs-2d@1.0.0 bridge 1 global script is checked; HTML and other protocols require a different checker."); return done();
  }
  if (!source.length || source.length > AEGIS_CHECK_SOURCE_BYTES) {
    add(diagnostics, "source", "SOURCE_BUDGET", 0, "Source must contain 1 through 1048576 UTF-8 bytes."); return done();
  }
  const admission = scanSourceAdmission(source, lines);
  if (admission.surrogate !== undefined) {
    add(diagnostics, "source", "SOURCE_UTF8", admission.surrogate, "Source contains an unpaired UTF-16 surrogate and cannot be encoded as valid UTF-8."); return done();
  }
  const bytes = Buffer.byteLength(source, "utf8");
  if (bytes > AEGIS_CHECK_SOURCE_BYTES) {
    add(diagnostics, "source", "SOURCE_BUDGET", 0, "Source exceeds 1048576 UTF-8 bytes."); return done();
  }
  identity = sourceIdentity(source, bytes);
  const nesting = admission.nesting;
  if (nesting !== undefined) {
    add(diagnostics, "source", "SOURCE_NESTING_BUDGET", nesting,
      "Source exceeds the fixed 128-layer raw delimiter budget before parsing.",
      { hint: "Reduce raw (), [] and {} nesting to 128 layers; delimiters in strings, comments and regexps also count." });
    return done();
  }
  timings.sourceMs = performance.now() - stage; stage = performance.now();
  add(checked, "source", "SOURCE_VALID", 0, "Source is valid Unicode within the fixed UTF-8 byte budget.");
  let useRaw = eagerRawSupported();
  if (profile) profile.parserMode = useRaw ? "raw" : "json";
  const prefix = { diagnostics: diagnostics.length, checked: checked.length, unchecked: unchecked.length };
  for (;;) {
    const attemptStart = performance.now();
    let staticStage: "parse" | "ast" | "rules" = "parse";
    let rawParseFailed = false;
    try {
      checkpoint("parse");
      const parseStart = profile ? performance.now() : 0;
      const parserOptions: EagerParserOptions = { lang: "js", sourceType: "script", showSemanticErrors: true,
        preserveParens: false, ...(useRaw ? { experimentalRawTransfer: true as const } : {}) };
      let parsed: ReturnType<typeof parseSync>;
      try {
        if (profile && useRaw) profile.rawAttempts++;
        // Eager raw returns an ordinary ESTree result; Oxc caches its buffer before returning.
        parsed = parseSync("program.js", source, parserOptions);
      } catch (error) {
        if (useRaw) { rawParseFailed = true; throw error; }
        add(unchecked, "parse", "PARSER_UNAVAILABLE", 0, "Oxc could not complete parsing."); return done();
      } finally { if (profile) profile.parseSyncMs = (profile.parseSyncMs ?? 0) + performance.now() - parseStart; }
      const errorsStart = profile ? performance.now() : 0;
      for (const error of parsed.errors) {
        add(diagnostics, "parse", "PARSE_ERROR", error.labels[0]?.start ?? 0, error.message, error.helpMessage ? { hint: error.helpMessage } : {});
      }
      if (profile) profile.parseErrorsMs = (profile.parseErrorsMs ?? 0) + performance.now() - errorsStart;
      timings.parseMs = (timings.parseMs ?? 0) + performance.now() - stage; stage = performance.now();
      if (diagnostics.length) return done();
      add(checked, "parse", "GLOBAL_SCRIPT_VALID", 0, "Oxc parsed JavaScript as a global script with semantic errors enabled.");
      staticStage = "ast";
      checkpoint("ast");

      const programStart = profile ? performance.now() : 0;
      const program = parsed.program;
      if (profile) profile.programMs = (profile.programMs ?? 0) + performance.now() - programStart;
      const scopeStart = profile ? performance.now() : 0;
      const entries: Entry[] = [], bindings = new WeakSet<Node>(), annexB = new WeakSet<Node>();
      const stack: Entry[] = [{ node: program, scope: { functionScope: true, strict: hasUseStrict(program), bindings: new Set() } }];
      while (stack.length) {
        const entry = stack.pop()!, n = entry.node;
        if (entries.length >= AST_NODES) {
          if (profile) { profile.scopeMs = (profile.scopeMs ?? 0) + performance.now() - scopeStart; profile.nodeCount = entries.length; profile.ruleEntries = entries.length; }
          add(diagnostics, "policy", "AST_BUDGET", n.start, "AST exceeds the fixed 100000-node traversal budget."); return done();
        }
        const fn = isFunction(n);
        if (n.type === "FunctionDeclaration" && n.id) {
          pattern(n.id, entry.scope, bindings);
          if (!entry.scope.strict && !entry.scope.functionScope) {
            let outer = entry.scope;
            while (!outer.functionScope && outer.parent) outer = outer.parent;
            (outer.maybeBindings ??= new Set()).add(n.id.name);
            annexB.add(n);
          }
        }
        if (n.type === "ClassDeclaration" && n.id) pattern(n.id, entry.scope, bindings);
        if (fn || createsScope(n)) {
          // Body vars must not hide unavailable globals used in parameter defaults.
          const functionBody = n.type === "BlockStatement" && entry.key === "body" && entry.parent && isFunction(entry.parent);
          entry.scope = { parent: entry.scope, functionScope: fn || n.type === "StaticBlock" || !!functionBody,
            strict: entry.scope.strict || hasUseStrict(n) || n.type === "ClassDeclaration" || n.type === "ClassExpression",
            argumentsBinding: n.type === "FunctionDeclaration" || n.type === "FunctionExpression", bindings: new Set() };
        }
        if (n.type === "FunctionExpression" && n.id) pattern(n.id, entry.scope, bindings);
        if (n.type === "ClassExpression" && n.id) pattern(n.id, entry.scope, bindings);
        if (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression") {
          for (const p of n.params) pattern(p, entry.scope, bindings);
        }
        if (n.type === "CatchClause" && n.param) pattern(n.param, entry.scope, bindings);
        if (n.type === "VariableDeclaration") {
          let scope = entry.scope;
          if (n.kind === "var") while (!scope.functionScope && scope.parent) scope = scope.parent;
          for (const d of n.declarations) pattern(d.id, scope, bindings);
        }
        entries.push(entry);
        pushChildren(stack, n, entry.scope);
      }
      if (profile) { profile.scopeMs = (profile.scopeMs ?? 0) + performance.now() - scopeStart; profile.nodeCount = entries.length; profile.ruleEntries = entries.length; }
      timings.astMs = (timings.astMs ?? 0) + performance.now() - stage; stage = performance.now();
      staticStage = "rules";
      checkpoint("rules");
      const roots = new WeakMap<Node, ApiRoot>();
      let policyValid = true;
      const policyError = (code: string, n: Node, message: string) => { policyValid = false; add(diagnostics, "policy", code, n.start, message); };
      for (const e of entries) {
        const n = e.node;
        if (annexB.has(n)) add(unchecked, "policy", "ANNEX_B_SCOPE", n.start, "A non-strict block function may create an outer binding under Annex B; its availability outside the block is not determined.");
        if (n.type === "Identifier" && bindings.has(n) && (n.name === "lp" || n.name === "globalThis")) {
          add(unchecked, "policy", "SHADOWED_API", n.start, "A local binding shadows an Aegis API root; calls through this binding cannot be checked.");
        }
        if (n.type === "Identifier" && reference(e, bindings) && !bound(e.scope, n.name)) {
          if (!globals.has(n.name)) policyError("GLOBAL_DENIED", n, `Global ${n.name} is not available in the program realm.`);
          else if (n.name === "eval" || n.name === "Function") add(unchecked, "policy", "DYNAMIC_CODE", n.start, "Dynamically generated code is not statically checked.");
          else if ((n.name === "lp" || n.name === "globalThis") && !(e.parent?.type === "MemberExpression" && e.key === "object")) {
            add(unchecked, "policy", "API_ALIAS", n.start, "An API root is used indirectly; alias and reflection data flow is not checked.");
          }
        }
        if (n.type === "ThisExpression") add(unchecked, "policy", "DYNAMIC_THIS", n.start, "The receiver of this cannot be established statically.");
        if (n.type === "WithStatement") policyError("DYNAMIC_SCOPE_DENIED", n, "with changes name resolution dynamically and is not supported by the fixed static policy.");
        if (n.type === "ImportExpression" || (n.type === "MetaProperty" && n.meta.name === "import")) policyError("MODULE_DENIED", n, "Module loading and import metadata are not available in the global-script runtime.");
        if (n.type !== "MemberExpression") continue;
        const api = root(n.object, e.scope, roots), name = propertyName(n.property, n.computed);
        if (!api) {
          if (name === "constructor") add(unchecked, "policy", "DYNAMIC_CODE", n.start, "Constructor access can create code that is not statically checked.");
          continue;
        }
        if (name === undefined) { add(unchecked, "policy", "DYNAMIC_MEMBER", n.start, "The API member name is dynamic."); continue; }
        if (api === "globalThis" && !globals.has(name)) policyError("GLOBAL_MEMBER_DENIED", n.property, `globalThis.${name} is not available in the program realm.`);
        if (api === "lp" && !methods.has(name)) policyError("LP_MEMBER_DENIED", n.property, `lp.${name} is not an exposed Aegis method.`);
        if (api === "globalThis" && (name === "eval" || name === "Function")) add(unchecked, "policy", "DYNAMIC_CODE", n.start, "Dynamically generated code is not statically checked.");
        if (api === "globalThis" && (name === "lp" || name === "globalThis") && !(e.parent?.type === "MemberExpression" && e.key === "object")) {
          add(unchecked, "policy", "API_ALIAS", n.start, "An API root is used indirectly; alias and reflection data flow is not checked.");
        }
        if (api !== "lp" || !methods.has(name)) continue;
        if (e.parent?.type !== "CallExpression" || e.key !== "callee") {
          add(unchecked, "policy", "API_ALIAS", n.start, "The lp method is used indirectly; its arguments cannot be checked."); continue;
        }
        const call = e.parent, args = call.arguments;
        if (args.some(a => a.type === "SpreadElement")) { add(unchecked, "contract", "DYNAMIC_ARGUMENTS", call.start, "Spread arguments prevent static contract checking."); continue; }
        if (name === "present") {
          const value = literal(args[0]);
          if (!value.known) add(unchecked, "contract", value.reason === "depth" ? "LITERAL_ANALYSIS_BUDGET" : "DYNAMIC_FRAME", (args[0] ?? call).start,
            value.reason === "depth" ? "Literal analysis exceeded its 32-level recursion budget; frame schema validation did not complete." : "Frame data is dynamic; parseAegisFrame must validate it at runtime.");
          else try {
            parseAegisFrame(value.value);
            add(checked, "contract", "FRAME_VALID", args[0].start, "Literal frame satisfies parseAegisFrame.");
          } catch (error) {
            const path = error instanceof AegisRuntimeError ? error.path : "";
            add(diagnostics, "contract", "FRAME_INVALID", fieldNode(args[0], path).start, `Literal frame violates ${error instanceof AegisRuntimeError ? error.rule : "schema"}.`, { path });
          }
        }
        if (name === "setOutput" || name === "invoke") {
          let wireOption: unknown = name === "setOutput" ? 0 : "check";
          const validateEnvelope = (data: unknown, optionValue: unknown, wireName: unknown = "check") =>
            parseAegisEnvelope({ bridge_version: 1, instance_id: "check", session_id: "check", execution_epoch: 1, request_id: "check",
              kind: name === "setOutput" ? "set_output" : "invoke",
              payload: name === "setOutput" ? { name: wireName, value: data, expected_revision: optionValue }
                : { name: wireName, args: data, invocation_id: optionValue } });
          const option = args[2], expected = name === "setOutput" ? "expectedRevision" : "invocationId";
          if (!option) add(unchecked, "contract", "OPTIONS_MISSING", call.start, `No ${expected} option was supplied.`);
          else if (option.type !== "ObjectExpression") add(unchecked, "contract", "DYNAMIC_OPTIONS", option.start, "Options are dynamic; their keys and values cannot be checked.");
          else {
            const keys = new Set<string>(); let dynamic = false, overwrittenByUnknown = false;
            let finalProperty: Extract<Node, { type: "Property" }> | undefined;
            for (const p of option.properties) {
              if (p.type !== "Property") { dynamic = true; overwrittenByUnknown = true; add(unchecked, "contract", "DYNAMIC_OPTIONS", p.start, "Spread options cannot be checked statically."); continue; }
              const key = propertyName(p.key, p.computed);
              if (key === undefined) { dynamic = true; overwrittenByUnknown = true; add(unchecked, "contract", "DYNAMIC_OPTIONS", p.start, "Computed option key cannot be checked statically."); }
              else if (key !== expected) add(diagnostics, "contract", "OPTION_KEY_INVALID", p.key.start, `Only ${expected} is allowed in ${name} options.`, { hint: `Use { ${expected}: value }.`, path: `/options/${key.replaceAll("~", "~0").replaceAll("/", "~1")}` });
              else {
                keys.add(key);
                finalProperty = p; overwrittenByUnknown = false;
              }
            }
            if (finalProperty) {
                const p = finalProperty;
                const value = !overwrittenByUnknown && p.kind === "init" && !p.method ? literal(p.value) : { known: false as const };
                if (!value.known) add(unchecked, "contract", "DYNAMIC_OPTION_VALUE", p.value.start, `${expected} is dynamic; its runtime value is unchecked.`);
                else try {
                  // Reuse owner validation for wire option values instead of duplicating its schema.
                  validateEnvelope(null, value.value);
                  wireOption = value.value;
                  add(checked, "contract", "OPTION_VALID", p.start, `${expected} has a valid literal value.`);
                } catch { add(diagnostics, "contract", "OPTION_VALUE_INVALID", p.value.start, `${expected} violates the runtime envelope schema.`); }
            }
            if (!keys.has(expected) && !dynamic) add(diagnostics, "contract", "OPTION_REQUIRED", option.start, `Options must contain ${expected}.`);
          }
          const id = literal(args[0]);
          if (!id.known) add(unchecked, "contract", "DYNAMIC_NAME", (args[0] ?? call).start, "The action or output name is dynamic.");
          else if (typeof id.value !== "string") add(diagnostics, "contract", "NAME_INVALID", args[0].start, "The action or output name must be a string.");
          else if (!options.artifact) add(unchecked, "contract", "ARTIFACT_CONTEXT_MISSING", args[0].start, "Artifact declarations were not supplied; name membership is unchecked.");
          else {
            const declared = name === "invoke" ? options.artifact.required_actions.includes(id.value) : Object.hasOwn(options.artifact.outputs, id.value);
            if (!declared) add(diagnostics, "contract", name === "invoke" ? "ACTION_UNDECLARED" : "OUTPUT_UNDECLARED", args[0].start, `The ${name === "invoke" ? "action" : "output"} is not declared by the artifact.`);
            else add(checked, "contract", "NAME_DECLARED", args[0].start, "Literal name belongs to the artifact declarations.");
          }
          // Output values and action arguments can contain dynamic state even with a literal name.
          const data = literal(args[1]);
          if (!data.known) add(unchecked, "contract", "DYNAMIC_PAYLOAD", (args[1] ?? call).start, "The payload is dynamic; Host validation remains required.");
          else try {
            // Known fields use their actual wire values. Unknown name/option fields already remain unchecked.
            validateEnvelope(data.value, wireOption, id.known && typeof id.value === "string" ? id.value : "check");
            add(checked, "contract", "PAYLOAD_VALID", args[1].start, "Literal payload satisfies owner envelope validation with the known wire fields.");
          } catch (error) {
            const path = error instanceof AegisRuntimeError ? error.path : "";
            const invalidName = path === "/payload/name";
            add(diagnostics, "contract", invalidName ? "NAME_INVALID" : "PAYLOAD_INVALID", (invalidName ? args[0] : args[1]).start,
              `Literal ${name} envelope violates ${error instanceof AegisRuntimeError ? error.rule : "schema"}.`,
              { path, hint: "Use finite JSON data within the owner envelope message and container-depth budgets." });
          }
        }
        if (name === "openUrl") {
          if (!options.artifact) add(unchecked, "contract", "ARTIFACT_CONTEXT_MISSING", call.start, "Client-effect declarations were not supplied.");
          else if (!options.artifact.client_effects.includes("openUrl")) add(diagnostics, "contract", "EFFECT_UNDECLARED", call.start, "openUrl is not declared by the artifact.");
          add(unchecked, "contract", "HOST_URL_POLICY", call.start, "URL authorization and confirmation require the Host at runtime.");
        }
      }
      if (policyValid) add(checked, "policy", "DIRECT_API_CHECKED", 0, "Direct global and lp member references were checked against fixed allowlists; indirect access remains listed separately.");
      timings.rulesMs = (timings.rulesMs ?? 0) + performance.now() - stage; stage = performance.now();

      break;
    } catch (error) {
      if (!useRaw || !(error instanceof RangeError) && !rawParseFailed) throw error;
      // Raw's recursive JS deserializer may overflow for a valid deep expression.
      // Retry the entire static phase once, with fresh scopes and no partial diagnostics.
      const key = staticStage === "parse" ? "parseMs" : staticStage === "ast" ? "astMs" : "rulesMs";
      timings[key] = (timings[key] ?? 0) + performance.now() - stage;
      diagnostics.length = prefix.diagnostics; checked.length = prefix.checked; unchecked.length = prefix.unchecked;
      useRaw = false;
      if (profile) { profile.parserMode = "json-fallback"; profile.fallbackReason = error instanceof RangeError ? "RAW_RANGE_ERROR" : "RAW_PARSE_ERROR"; profile.fallbackMs = performance.now() - attemptStart; }
    }
    stage = performance.now();
  }
  stage = performance.now();
  checkpoint("engineLoad");
  try {
    const engine = await (engineModule ??= newQuickJSWASMModuleFromVariant(variant));
    timings.engineLoadMs = performance.now() - stage; stage = performance.now();
    checkpoint("compile");
    const runtimeStart = performance.now();
    const runtime = engine.newRuntime();
    timings.runtimeMs = performance.now() - runtimeStart;
    timings.disposeMs = 0;
    const dispose = (value: { dispose(): void }) => {
      const disposalStart = performance.now();
      try { value.dispose(); } finally { timings.disposeMs! += performance.now() - disposalStart; }
    };
    try {
      runtime.setMemoryLimit(PROGRAM_RUNTIME_LIMITS.heap_bytes);
      runtime.setMaxStackSize(PROGRAM_RUNTIME_LIMITS.stack_bytes);
      const contextStart = performance.now();
      const vm = runtime.newContext();
      timings.contextMs = performance.now() - contextStart;
      try {
        const evalStart = performance.now();
        let result: ReturnType<typeof vm.evalCode>;
        try { result = vm.evalCode(source, "program.js", { type: "global", compileOnly: true }); }
        finally { timings.evalMs = performance.now() - evalStart; }
        try {
          if (result.error) {
            const error = vm.dump(result.error) as { name?: string; message?: string; stack?: string; lineNumber?: number };
            const match = /program\.js:(\d+):(\d+)/.exec(error.stack ?? "");
            const line = match ? Number(match[1]) : error.lineNumber ?? 1;
            const engineColumn = match ? Number(match[2]) : 1;
            // QuickJS counts Unicode code points; the public API uses UTF-16 columns.
            const lineText = source.slice(lines[line - 1] ?? 0, lines[line] ?? source.length);
            const column = [...lineText].slice(0, engineColumn - 1).join("").length + 1;
            const list = error.name === "SyntaxError" ? diagnostics : unchecked;
            add(list, "engine", error.name === "SyntaxError" ? "ENGINE_SYNTAX" : "ENGINE_COMPILE_INCOMPLETE", 0,
              error.message ?? "QuickJS could not compile this program.", { position: { line, column } });
          } else add(checked, "engine", "QUICKJS_COMPILED", 0, "QuickJS 0.32.0 compiled the global script with compileOnly; no program code or pending jobs ran.");
        } finally { dispose(result); }
      } finally { dispose(vm); }
    } finally { dispose(runtime); }
  } catch { add(unchecked, "engine", "ENGINE_UNAVAILABLE", 0, "QuickJS initialization or compile-only validation could not complete."); }
  if (timings.engineLoadMs !== null) timings.compileMs = performance.now() - stage;
  return done();
}
