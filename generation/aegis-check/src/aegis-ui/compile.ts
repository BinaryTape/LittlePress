import { parseSync } from "oxc-parser";
import { transformSync } from "oxc-transform";
import { walk, type AnyNode } from "./ast.js";
import { findNestingProblem, UI_CHAIN_LIMIT, UI_NESTING_LIMIT } from "./nesting.js";
import { sceneFunctions, sceneScriptProblems } from "./scene-script.js";
import type { UiDiagnostic } from "./types.js";

/** Names only the 2.3.0 runtime gives a program. */
const SCENE_V3_NAMES = new Set(["InstancedMesh3D", "planRoute", "routeAt"]);
/** Components only the 2.3.0 runtime has. Programs also write a `Gauge` of their own, so these count only as the runtime's. */
const V3_COMPONENTS = new Set(["ThreeScene", "SceneBoard", "Gauge", "Sparkline", "EventList"]);

const encoder = new TextEncoder();
/** UTF-8 length of `text`, without Node's `Buffer`, so the checker also runs in a browser. */
export const utf8Bytes = (text: string): number => encoder.encode(text).length;

/**
 * Modules a model imports from habit. Their exports already exist inside the runtime, so an
 * import becomes a local constant read from the named object. Nothing is loaded.
 */
const MODULES: Readonly<Record<string, string>> = {
  react: "globalThis.React",
  "react-dom": "globalThis.ReactDOM",
  "react-dom/client": "globalThis.ReactDOM",
  preact: "globalThis",
  "preact/hooks": "globalThis",
  "preact/compat": "globalThis.React",
  littlepress: "globalThis",
  "@littlepress/ui": "globalThis",
};
/** Names that would fail at run time. Reported with their position so one repair can fix all. */
const UNAVAILABLE: Readonly<Record<string, string>> = {
  fetch: "Programs cannot use the network. Put the data in the program, or read Host data with useHostState().",
  XMLHttpRequest: "Programs cannot use the network.",
  WebSocket: "Programs cannot use the network.",
  EventSource: "Programs cannot use the network.",
  Image: "Programs cannot load pictures. Draw with shapes, paths, gradients and text.",
  Audio: "Programs cannot play sound.",
  AudioContext: "Programs cannot play sound.",
  Worker: "Run the work inside the program.",
  THREE: "three.js cannot be used directly. Describe the scene with <Scene3D>, <Mesh>, <Sphere>, <Line3D> and the other 3D components.",
  d3: "d3 is not available. Use the LineChart, BarChart and PieChart components, or draw with <svg>.",
  indexedDB: "Programs cannot store data. Keep it in component state.",
};
/**
 * Member names that fail at run time, and when a use of the name is that failing use:
 * `write` when assigned or called, `document` only as `document.cookie`, `prop` also as an
 * object key (a JSX attribute compiles to one). Other objects may use these names freely.
 */
const UNAVAILABLE_MEMBERS: Readonly<Record<string, { message: string; when: "write" | "document" | "any" | "prop" }>> = {
  innerHTML: { message: "innerHTML is not available. Return JSX elements instead.", when: "write" },
  outerHTML: { message: "outerHTML is not available. Return JSX elements instead.", when: "write" },
  dangerouslySetInnerHTML: { message: "dangerouslySetInnerHTML is not available. Return JSX elements instead.", when: "prop" },
  insertAdjacentHTML: { message: "insertAdjacentHTML is not available. Return JSX elements instead.", when: "any" },
  cookie: { message: "Programs cannot read or write cookies.", when: "document" },
};
export const UI_SOURCE_BYTES = 262_144;

export interface UiCompileResult {
  ok: boolean;
  /** Plain JavaScript for the runtime; present only when `ok`. */
  compiled?: string;
  /** Whether the authored program references the runtime's `HostImage` / `<lp-image>` node (`2.1.0`). */
  usesHostImage?: boolean;
  /** Whether the authored program references the runtime's `CanvasExport` / `<lp-canvas-export>` node (`2.1.0`). */
  usesCanvasExport?: boolean;
  /**
   * Props the program hands a `<Scene3D>` (or `h(Scene3D, …)`) in its own props object, spreads of
   * object literals included. Read from the parsed program, so comments, strings and JSX text
   * never count.
   */
  scene3dProps?: string[];
  /** Whether the program names a 2.3.0 scene piece (`InstancedMesh3D`, `planRoute`, `routeAt`, an `emissiveIntensity` prop) or a component 2.3.0 added. */
  usesSceneV3?: boolean;
  /** Whether the program has a `<ThreeScene>`, which draws only where the Host allows scene scripts. */
  usesSceneScripts?: boolean;
  diagnostics: UiDiagnostic[];
  /** Maps a one-based line and column of `compiled` to the authored source. */
  locate(line: number, column: number): { line: number; column: number };
}

type Loc = { line: number; column: number };

function positions(text: string): (offset: number) => Loc {
  const starts = [0];
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) === 10) starts.push(index + 1);
  return offset => {
    let low = 0, high = starts.length - 1;
    while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle] <= offset) low = middle; else high = middle - 1; }
    return { line: low + 1, column: offset - starts[low] + 1 };
  };
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** Decodes source-map mappings into, per generated line, `[generatedColumn, sourceLine, sourceColumn]`. */
function decodeMappings(mappings: string): number[][][] {
  const lines: number[][][] = [];
  let sourceLine = 0, sourceColumn = 0;
  for (const group of mappings.split(";")) {
    const segments: number[][] = [];
    let generatedColumn = 0;
    for (const segment of group.split(",")) {
      if (!segment) continue;
      const fields: number[] = [];
      let value = 0, shift = 0;
      for (const char of segment) {
        const digit = BASE64.indexOf(char);
        value += (digit & 31) << shift;
        if (digit & 32) { shift += 5; continue; }
        fields.push(value & 1 ? -(value >> 1) : value >> 1);
        value = 0; shift = 0;
      }
      generatedColumn += fields[0];
      if (fields.length >= 4) { sourceLine += fields[2]; sourceColumn += fields[3]; segments.push([generatedColumn, sourceLine, sourceColumn]); }
    }
    lines.push(segments);
  }
  return lines;
}

/** Whether a use of an unavailable member name is the use that fails at run time. */
function failingMember(node: AnyNode, parent: AnyNode | null): string | undefined {
  if (node.type === "Property" && !node.computed) {
    const name = (node.key as { name?: string }).name;
    return name && Object.hasOwn(UNAVAILABLE_MEMBERS, name) && UNAVAILABLE_MEMBERS[name].when === "prop" ? name : undefined;
  }
  if (node.type !== "MemberExpression" || node.computed) return undefined;
  const name = (node.property as { name?: string }).name;
  if (!name || !Object.hasOwn(UNAVAILABLE_MEMBERS, name)) return undefined;
  const { when } = UNAVAILABLE_MEMBERS[name];
  if (when === "any" || when === "prop") return name;
  if (when === "write") {
    const assigned = parent?.type === "AssignmentExpression" && parent.left === node;
    const called = parent?.type === "CallExpression" && parent.callee === node;
    return assigned || called ? name : undefined;
  }
  const object = node.object as AnyNode;
  const isDocument = (object.type === "Identifier" && object.name === "document")
    || (object.type === "MemberExpression" && !object.computed && (object.property as { name?: string }).name === "document");
  return isDocument ? name : undefined;
}

/**
 * Turns one authored file (JSX, optionally with TypeScript annotations and `import`/`export`
 * statements) into the plain script the runtime evaluates. Line numbers are preserved from the
 * transformed code, and `locate` maps them back to the authored source. With `sceneScripts`, a
 * `<ThreeScene>` may draw with three.js and its `draw` function is checked for names it cannot see.
 */
export function compileUiProgram(source: string, options: { sceneScripts?: boolean } = {}): UiCompileResult {
  const diagnostics: UiDiagnostic[] = [];
  const sourceAt = positions(source);
  const identity = (line: number, column: number) => ({ line, column });
  const fail = (): UiCompileResult => ({ ok: false, diagnostics, locate: identity });
  if (typeof source !== "string" || !source.trim()) {
    diagnostics.push({ severity: "error", phase: "source", code: "SOURCE_EMPTY", line: 1, column: 1, message: "The program is empty." });
    return fail();
  }
  if (utf8Bytes(source) > UI_SOURCE_BYTES) {
    diagnostics.push({ severity: "error", phase: "source", code: "SOURCE_BUDGET", line: 1, column: 1, message: `The program is larger than ${UI_SOURCE_BYTES} bytes.` });
    return fail();
  }
  const nesting = findNestingProblem(source);
  if (nesting) {
    diagnostics.push({ severity: "error", phase: "source", code: "SOURCE_BUDGET", ...sourceAt(nesting.offset), message: nesting.kind === "nesting"
      ? `Brackets or elements are nested more than ${UI_NESTING_LIMIT} levels deep.`
      : `More than ${UI_CHAIN_LIMIT} operators, calls or unbraced statements are chained without a break.`,
    hint: "Split the expression, or build deep structures with a loop at run time." });
    return fail();
  }
  try {
    return compileChecked(source, options.sceneScripts === true, diagnostics, sourceAt, fail);
  } catch (error) {
    // The JavaScript side of the parser and this file's own passes can still run out of stack.
    if (!(error instanceof RangeError)) throw error;
    diagnostics.push({ severity: "error", phase: "source", code: "SOURCE_BUDGET", line: 1, column: 1, message: "The program is nested too deeply to compile." });
    return fail();
  }
}

function compileChecked(source: string, sceneScripts: boolean, diagnostics: UiDiagnostic[], sourceAt: (offset: number) => Loc, fail: () => UiCompileResult): UiCompileResult {
  const transformed = transformSync("program.tsx", source, {
    lang: "tsx", sourceType: "module", sourcemap: true,
    // Spelled out in full: a program is free to name its own variables `h`, `Fragment` or `React`.
    jsx: { runtime: "classic", pragma: "globalThis.React.createElement", pragmaFrag: "globalThis.React.Fragment" },
  });
  if (transformed.errors.length) {
    for (const error of transformed.errors.slice(0, 20)) {
      const at = sourceAt(error.labels?.[0]?.start ?? 0);
      diagnostics.push({ severity: "error", phase: "parse", code: "PARSE_ERROR", ...at, message: error.message, ...(error.helpMessage ? { hint: error.helpMessage } : {}) });
    }
    return fail();
  }
  const code = transformed.code;
  const map = transformed.map ? decodeMappings(transformed.map.mappings) : [];
  const codeAt = positions(code);
  const locate = (line: number, column: number): Loc => {
    const segments = map[line - 1];
    if (!segments?.length) return { line, column };
    let best = segments[0];
    for (const segment of segments) { if (segment[0] <= column - 1) best = segment; else break; }
    return { line: best[1] + 1, column: best[2] + 1 };
  };
  const original = (offset: number): Loc => { const at = codeAt(offset); return locate(at.line, at.column); };

  const parsed = parseSync("program.js", code, { lang: "js", sourceType: "module" });
  if (parsed.errors.length) {
    for (const error of parsed.errors.slice(0, 20)) {
      diagnostics.push({ severity: "error", phase: "parse", code: "PARSE_ERROR", ...original(error.labels?.[0]?.start ?? 0), message: error.message });
    }
    return fail();
  }

  // Each edit replaces one statement head with text that keeps the same number of lines.
  const edits: { start: number; end: number; text: string }[] = [];
  const replace = (start: number, end: number, text: string) => {
    const removed = code.slice(start, end).split("\n").length - 1;
    edits.push({ start, end, text: text + "\n".repeat(Math.max(0, removed - (text.split("\n").length - 1))) });
  };
  let entry: string | null = null;
  const declared = new Set<string>();
  const importedHostImageNames = new Set<string>();
  const importedCanvasExportNames = new Set<string>();
  // What each imported name is called in the runtime.
  const imported = new Map<string, string>();
  for (const statement of (parsed.program.body as unknown as AnyNode[])) {
    if (statement.type === "ImportDeclaration") {
      const name = String((statement.source as { value: unknown }).value);
      const specifiers = (statement.specifiers ?? []) as AnyNode[];
      if (/\.(css|scss|less)$/.test(name)) {
        diagnostics.push({ severity: "warning", phase: "policy", code: "STYLE_IMPORT_IGNORED", ...original(statement.start), message: `"${name}" was ignored. Programs cannot load style sheets; use the style prop.` });
        replace(statement.start, statement.end, "");
        continue;
      }
      // Own entries only: `import x from "toString"` is an unknown package, not a prototype member.
      const base = Object.hasOwn(MODULES, name) ? MODULES[name] : undefined;
      if (sceneScripts && name === "three" && specifiers.every(item => item.type !== "ImportSpecifier" && (item.local as { name: string }).name === "THREE")) {
        diagnostics.push({ severity: "warning", phase: "policy", code: "IMPORT_IGNORED", ...original(statement.start), message: "The import of three was ignored. THREE is ready inside the scene's `draw` function." });
        replace(statement.start, statement.end, "");
        continue;
      }
      if (!base) {
        // One report per import: uses of its names are not reported again as missing globals.
        for (const specifier of specifiers) declared.add((specifier.local as { name: string }).name);
        const scene = /^(three|@react-three\/)/.test(name);
        diagnostics.push({ severity: "error", phase: "policy", code: "MODULE_UNAVAILABLE", ...original(statement.start), message: `Cannot import "${name}". Programs cannot load packages.`, hint: scene && sceneScripts ? "THREE and the kit are ready inside the `draw` function of a <ThreeScene>. Remove the import and write THREE.Name." : scene ? "For 3D, use <Scene3D> with <Mesh>, <Sphere>, <Box>, <Line3D>, <Label3D> and <Surface3D>. They need no import." : "Use React hooks, the built-in components, <svg> and <canvas>. They need no import." });
        replace(statement.start, statement.end, "");
        continue;
      }
      const bindings: string[] = [];
      for (const specifier of specifiers) {
        const local = (specifier.local as { name: string }).name;
        declared.add(local);
        if (specifier.type === "ImportSpecifier") {
          const named = specifier.imported as { name?: string; value?: string };
          const key = named.name ?? named.value ?? local;
          imported.set(local, key);
          if (key === "HostImage") importedHostImageNames.add(local);
          if (key === "CanvasExport") importedCanvasExportNames.add(local);
          // A hook or component imported by name is read from the module object, or from the
          // global of the same name when the module object does not carry it.
          bindings.push(key === "default" ? `${local} = ${base}` : `${local} = ${base === "globalThis" ? `globalThis[${JSON.stringify(key)}]` : `(${base}[${JSON.stringify(key)}] ?? globalThis[${JSON.stringify(key)}])`}`);
        } else bindings.push(`${local} = ${base}`);
      }
      replace(statement.start, statement.end, bindings.length ? `const ${bindings.join(", ")};` : "");
    } else if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration as AnyNode;
      const named = (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") && declaration.id;
      if (named) { entry = (declaration.id as { name: string }).name; replace(statement.start, declaration.start, ""); }
      else { entry = "__lpDefault"; replace(statement.start, declaration.start, "const __lpDefault = "); }
    } else if (statement.type === "ExportNamedDeclaration") {
      const declaration = statement.declaration as AnyNode | null;
      if (declaration) replace(statement.start, declaration.start, "");
      else {
        if (statement.source) diagnostics.push({ severity: "error", phase: "policy", code: "MODULE_UNAVAILABLE", ...original(statement.start), message: "Programs cannot re-export from another module." });
        for (const specifier of (statement.specifiers ?? []) as AnyNode[]) {
          const exported = specifier.exported as { name?: string; value?: string };
          if ((exported.name ?? exported.value) === "default") entry = (specifier.local as { name: string }).name;
        }
        replace(statement.start, statement.end, "");
      }
    } else if (statement.type === "ExportAllDeclaration") {
      diagnostics.push({ severity: "error", phase: "policy", code: "MODULE_UNAVAILABLE", ...original(statement.start), message: "Programs cannot re-export from another module." });
      replace(statement.start, statement.end, "");
    }
  }

  // Names the program declares anywhere. A reference to an unavailable global is reported only
  // when the program did not declare that name itself.
  const isElementFactoryCall = (call: AnyNode | null): boolean => {
    if (!call || call.type !== "CallExpression") return false;
    const callee = call.callee as AnyNode | undefined;
    if (!callee) return false;
    if (callee.type === "Identifier") return callee.name === "createElement" || callee.name === "h";
    if (callee.type === "MemberExpression" && !callee.computed) {
      const prop = (callee.property as { name?: string } | undefined)?.name;
      return prop === "createElement" || prop === "h";
    }
    return false;
  };
  const references: AnyNode[] = [], componentReferences: AnyNode[] = [];
  const draws: { kind: AnyNode; value: AnyNode }[] = [];
  let hostImageReferenced = false;
  let hostImageImportedUsed = false;
  let hostImageTagUsed = false;
  let canvasExportReferenced = false;
  let canvasExportImportedUsed = false;
  let canvasExportTagUsed = false;
  const scene3dProps = new Set<string>();
  let usesSceneV3 = false;
  const keyName = (property: AnyNode): string | undefined => {
    const key = property.key as AnyNode | undefined;
    if (!key) return undefined;
    if (!property.computed && key.type === "Identifier") return key.name as string;
    return key.type === "Literal" && typeof key.value === "string" ? key.value : undefined;
  };
  // The names an element's props argument sets, with their values: its own keys, and those of object
  // literals it spreads or merges (`{...{a: 1}}`, `{...(on ? {a: 1} : {})}`, `Object.assign({}, {a: 1})`).
  const eachProp = (props: unknown, visit: (name: string, value: AnyNode) => void): void => {
    const node = props as AnyNode | null | undefined;
    if (!node || typeof node !== "object") return;
    if (node.type === "ObjectExpression") {
      for (const item of node.properties as AnyNode[]) {
        if (item.type === "Property") { const name = keyName(item); if (name) visit(name, item.value as AnyNode); }
        else if (item.type === "SpreadElement") eachProp(item.argument, visit);
      }
    } else if (node.type === "ConditionalExpression") { eachProp(node.consequent, visit); eachProp(node.alternate, visit); }
    else if (node.type === "LogicalExpression") { eachProp(node.left, visit); eachProp(node.right, visit); }
    else if (node.type === "ParenthesizedExpression") eachProp(node.expression, visit);
    else if (node.type === "CallExpression") for (const argument of node.arguments as unknown[]) eachProp(argument, visit);
  };
  walk(parsed.program, (node, parent) => {
    if (node.type === "ImportExpression") diagnostics.push({ severity: "error", phase: "policy", code: "MODULE_UNAVAILABLE", ...original(node.start), message: "import() is not available. Programs cannot load packages." });
    if (node.type === "VariableDeclarator" || node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ClassDeclaration" || node.type === "ArrowFunctionExpression" || node.type === "CatchClause") {
      const targets: unknown[] = node.type === "VariableDeclarator" ? [node.id] : node.type === "CatchClause" ? [node.param] : [node.id, ...((node.params as unknown[]) ?? [])];
      for (const target of targets) walk(target, inner => { if (inner.type === "Identifier") declared.add(inner.name as string); });
    }
    if (node.type === "Identifier" && (node.name === "HostImage" || importedHostImageNames.has(node.name as string))) {
      const key = parent?.type === "MemberExpression" && parent.property === node && !parent.computed;
      const property = parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand;
      const importSpec = parent?.type === "ImportSpecifier";
      if (!key && !property && !importSpec) {
        if (importedHostImageNames.has(node.name as string)) hostImageImportedUsed = true;
        else hostImageReferenced = true;
      }
    }
    if (node.type === "Identifier" && (node.name === "CanvasExport" || importedCanvasExportNames.has(node.name as string))) {
      const key = parent?.type === "MemberExpression" && parent.property === node && !parent.computed;
      const property = parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand;
      const importSpec = parent?.type === "ImportSpecifier";
      if (!key && !property && !importSpec) {
        if (importedCanvasExportNames.has(node.name as string)) canvasExportImportedUsed = true;
        else canvasExportReferenced = true;
      }
    }
    if (node.type === "Literal" && node.value === "lp-image" && isElementFactoryCall(parent) && Array.isArray(parent?.arguments) && parent.arguments[0] === node) {
      hostImageTagUsed = true;
    }
    if (node.type === "Literal" && node.value === "lp-canvas-export" && isElementFactoryCall(parent) && Array.isArray(parent?.arguments) && parent.arguments[0] === node) {
      canvasExportTagUsed = true;
    }
    if (node.type === "CallExpression" && Array.isArray(node.arguments)) {
      const [kind, props] = node.arguments as AnyNode[];
      if ((kind?.type === "Identifier" && kind.name === "Scene3D") || (kind?.type === "Literal" && kind.value === "lp-scene3d")) eachProp(props, name => scene3dProps.add(name));
      if (kind?.type === "Identifier") eachProp(props, (name, value) => { if (name === "draw") draws.push({ kind, value }); });
      if (kind?.type === "Literal" && kind.value === "lp-instanced-mesh" && isElementFactoryCall(node)) usesSceneV3 = true;
    }
    if (node.type === "Identifier" && SCENE_V3_NAMES.has(node.name as string) && !(parent?.type === "MemberExpression" && parent.property === node && !parent.computed)
      && !(parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand)) usesSceneV3 = true;
    if (node.type === "Identifier" && V3_COMPONENTS.has(imported.get(node.name as string) ?? (node.name as string)) && parent?.type !== "ImportSpecifier"
      && !(parent?.type === "MemberExpression" && parent.property === node && !parent.computed) && !(parent?.type === "Property" && parent.key === node && !parent.computed)) componentReferences.push(node);
    if (node.type === "Property" && (keyName(node) === "emissiveIntensity" || keyName(node) === "emissive-intensity")) usesSceneV3 = true;
    if (node.type === "Identifier" && Object.hasOwn(UNAVAILABLE, node.name as string)) {
      const key = parent?.type === "MemberExpression" && parent.property === node && !parent.computed;
      const property = parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand;
      if (!key && !property) references.push(node);
    }
    const member = failingMember(node, parent);
    if (member) diagnostics.push({ severity: "error", phase: "policy", code: "API_UNAVAILABLE", ...original(node.start), message: UNAVAILABLE_MEMBERS[member].message });
  });
  // The runtime's component a name stands for, unless the program has something of its own by that name.
  const component = (node: AnyNode): string | undefined => imported.get(node.name as string) ?? (declared.has(node.name as string) ? undefined : (node.name as string));
  const used = componentReferences.map(node => ({ node, name: component(node) })).filter(({ name }) => name !== undefined && V3_COMPONENTS.has(name));
  if (used.length) usesSceneV3 = true;
  const threeScene = used.find(({ name }) => name === "ThreeScene")?.node;
  const scenes = sceneFunctions(parsed.program, sceneScripts ? draws.filter(({ kind }) => component(kind) === "ThreeScene").map(({ value }) => value) : []);
  if (threeScene && !sceneScripts) diagnostics.push({ severity: "error", phase: "policy", code: "API_UNAVAILABLE", ...original(threeScene.start), message: "ThreeScene is not available: this app does not run scene scripts.", hint: "Draw 3D with <Scene3D> and <Mesh>, <Sphere>, <Box>, <Line3D>, <Label3D> and the other 3D components." });
  for (const draw of scenes) for (const problem of sceneScriptProblems(parsed.program, draw, name => name !== "THREE" && Object.hasOwn(UNAVAILABLE, name)))
    diagnostics.push({ severity: "error", phase: "policy", code: "SCENE_SCRIPT_NAMES", ...original(problem.offset), message: problem.message, hint: problem.hint });
  for (const node of references) {
    const name = node.name as string;
    // Fine inside a program that has a <ThreeScene>; without one it is unavailable as before.
    if (sceneScripts && threeScene && name === "THREE") continue;
    if (!declared.has(name)) diagnostics.push({ severity: "error", phase: "policy", code: "API_UNAVAILABLE", ...original(node.start), message: `${name} is not available. ${UNAVAILABLE[name]}` });
  }
  if (diagnostics.some(item => item.severity === "error")) return { ok: false, diagnostics, locate };

  let body = "", cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) { body += code.slice(cursor, edit.start) + edit.text; cursor = edit.end; }
  body += code.slice(cursor);
  // One function scope: the program's names cannot collide with the runtime's globals, and the
  // opening stays on line 1 so run-time line numbers match the transformed code.
  const root = entry ?? 'typeof App === "undefined" ? undefined : App';
  const compiled = `(function () { "use strict"; ${body}\n;globalThis.__lpMount(${root});\n})();\n`;
  const prefix = '(function () { "use strict"; '.length;
  const usesHostImage = (hostImageReferenced && !declared.has("HostImage")) || hostImageImportedUsed || hostImageTagUsed;
  const usesCanvasExport = (canvasExportReferenced && !declared.has("CanvasExport")) || canvasExportImportedUsed || canvasExportTagUsed;
  return { ok: true, compiled, usesHostImage, usesCanvasExport, scene3dProps: [...scene3dProps].sort(), usesSceneV3, usesSceneScripts: threeScene !== undefined, diagnostics, locate: (line, column) => locate(line, line === 1 ? Math.max(1, column - prefix) : column) };
}
