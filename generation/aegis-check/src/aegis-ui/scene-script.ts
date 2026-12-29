import { UI_CATALOG } from "@littlepress/aegis/trial";
import { childrenOf, walk, type AnyNode } from "./ast.js";

// The `draw` function of a `<ThreeScene>` is sent as text and runs in a Worker, so a name it takes from
// the rest of the program does not exist there. The trial run never runs it; its names are checked here.

/** Plain JavaScript, and what a Worker offers that the scene keeps (three-stage.js takes the rest away). */
const WORKER_NAMES = new Set(["undefined", "NaN", "Infinity", "arguments", "globalThis", "self", "window", "document", "console",
  "Object", "Array", "String", "Number", "Boolean", "Symbol", "BigInt", "Function", "Math", "JSON", "Date", "RegExp", "Intl", "Reflect", "Proxy", "Promise", "Iterator",
  "Map", "Set", "WeakMap", "WeakSet", "WeakRef", "FinalizationRegistry", "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "EvalError", "URIError", "AggregateError",
  "ArrayBuffer", "SharedArrayBuffer", "DataView", "Atomics", "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float16Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
  "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI", "structuredClone", "queueMicrotask", "atob", "btoa",
  "requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "crypto", "navigator", "location", "addEventListener", "removeEventListener", "dispatchEvent",
  "innerWidth", "innerHeight", "devicePixelRatio", "OffscreenCanvas", "OffscreenCanvasRenderingContext2D", "WebGLRenderingContext", "WebGL2RenderingContext", "ImageData", "ImageBitmap", "createImageBitmap", "Path2D", "TextMetrics",
  "DOMMatrix", "DOMPoint", "DOMRect", "Blob", "File", "FileReader", "URL", "URLSearchParams", "TextEncoder", "TextDecoder", "Event", "EventTarget", "CustomEvent", "MessageChannel", "AbortController", "AbortSignal"]);
const SCENE_NAMES = new Set(UI_CATALOG.sceneScriptNames);
/** Programs write or import these themselves with the same meaning; the scene then uses its own. */
const SAME_IN_SCENE = new Set(["THREE", "clamp", "lerp"]);
/** What belongs to the page's side of the program. */
const PAGE_NAMES = new Set([...UI_CATALOG.components, ...UI_CATALOG.sceneComponents, "React", "ReactDOM", "lp", "h", "Fragment", "createElement"]);

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const SCOPES = new Set([...FUNCTIONS, "BlockStatement", "StaticBlock", "ForStatement", "ForInStatement", "ForOfStatement", "SwitchStatement", "CatchClause", "ClassDeclaration", "ClassExpression"]);
/** `names` holds what each name is given where it is declared, or null when that is not one expression. */
interface Scope { names: Map<string, AnyNode | null>; parent: Scope | null; holdsVar: boolean }

/** The names a declaration or a parameter binds: `{ a, b: [c = 1], ...d }` binds a, c and d. */
function boundNames(target: unknown): string[] {
  const names: string[] = [], pending = [target];
  while (pending.length) {
    const node = pending.pop() as AnyNode | null | undefined;
    if (!node) continue;
    if (node.type === "Identifier") names.push(node.name as string);
    else if (node.type === "ObjectPattern") pending.push(...(node.properties as unknown[]));
    else if (node.type === "ArrayPattern") pending.push(...(node.elements as unknown[]));
    else if ((node.type as string) === "Property") pending.push(node.value);
    else if (node.type === "AssignmentPattern") pending.push(node.left);
    else if (node.type === "RestElement") pending.push(node.argument);
  }
  return names;
}

/** Whether an identifier stands for a variable that is read or written, not for a key or a label. */
function isReference(node: AnyNode, parent: AnyNode | null): boolean {
  if (!parent) return true;
  const type = parent.type as string;
  if (type === "MemberExpression") return parent.property !== node || parent.computed === true;
  if (type === "Property" || type === "MethodDefinition" || type === "PropertyDefinition" || type === "AccessorProperty") return parent.key !== node || parent.computed === true;
  if (type === "LabeledStatement" || type === "BreakStatement" || type === "ContinueStatement" || type === "MetaProperty") return false;
  return !(type === "UnaryExpression" && parent.operator === "typeof");
}

/** The scope a name is declared in, seen from `scope`. */
function declaring(scope: Scope | null, name: string): Scope | null {
  let at = scope;
  while (at && !at.names.has(name)) at = at.parent;
  return at;
}

/** The scopes around `root`'s nodes that open one, and the identifiers whose name `root` does not declare, in source order. */
function resolve(root: AnyNode): { scopes: Map<AnyNode, Scope>; free: AnyNode[] } {
  const scopes = new Map<AnyNode, Scope>(), found: [AnyNode, Scope][] = [], outermost: Scope = { names: new Map(), parent: null, holdsVar: true };
  const pending: [AnyNode, AnyNode | null, Scope][] = [[root, null, outermost]];
  while (pending.length) {
    const [node, parent, outer] = pending.pop()!;
    let scope = outer;
    if (SCOPES.has(node.type)) { scope = { names: new Map(), parent: outer, holdsVar: FUNCTIONS.has(node.type) || node.type === "StaticBlock" }; scopes.set(node, scope); }
    const own = (node.id as AnyNode | null | undefined)?.name as string | undefined;
    if (FUNCTIONS.has(node.type)) {
      if (own) scope.names.set(own, node);
      for (const parameter of node.params as unknown[]) for (const name of boundNames(parameter)) scope.names.set(name, null);
      // The scene is a sloppy script: a function declared in a block also exists in the function around it.
      if (own && node.type === "FunctionDeclaration") for (let at: Scope | null = outer; at; at = at.parent) { at.names.set(own, node); if (at.holdsVar) break; }
    } else if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
      if (own) { scope.names.set(own, node); if (node.type === "ClassDeclaration") outer.names.set(own, node); }
    } else if (node.type === "CatchClause") for (const name of boundNames(node.param)) scope.names.set(name, null);
    else if (node.type === "ImportDeclaration") for (const item of node.specifiers as AnyNode[]) scope.names.set((item.local as AnyNode).name as string, null);
    else if (node.type === "VariableDeclaration") {
      let holder = scope;
      if (node.kind === "var") while (!holder.holdsVar && holder.parent) holder = holder.parent;
      for (const item of node.declarations as AnyNode[]) for (const name of boundNames(item.id)) holder.names.set(name, item.init as AnyNode | null);
    }
    if (node.type === "Identifier" && isReference(node, parent)) found.push([node, scope]);
    const children = childrenOf(node);
    for (let index = children.length - 1; index >= 0; index--) pending.push([children[index], node, scope]);
  }
  return { scopes, free: found.filter(([node, scope]) => !declaring(scope, node.name as string)).map(([node]) => node) };
}

/**
 * The functions a program hands to `<ThreeScene draw={…}>`, given every expression found in that prop.
 * One that cannot be told from the text (a prop of a wrapper, a lookup) is left out: nothing is claimed about it.
 */
export function sceneFunctions(program: unknown, draws: readonly AnyNode[]): AnyNode[] {
  // What each name stands for; null when that cannot be read here (a parameter, a destructured value).
  const values = new Map<string, (AnyNode | null)[]>(), functions = new Set<AnyNode>(), pending = [...draws], seen = new Set<AnyNode>();
  const declare = (name: string, value: AnyNode | null) => { values.set(name, [...(values.get(name) ?? []), value]); };
  if (draws.length) walk(program, node => {
    if (node.type === "FunctionDeclaration" && node.id) declare((node.id as AnyNode).name as string, node);
    else if (node.type === "VariableDeclarator") for (const name of boundNames(node.id)) declare(name, (node.id as AnyNode).type === "Identifier" ? (node.init as AnyNode | null) : null);
    if (FUNCTIONS.has(node.type)) for (const parameter of node.params as unknown[]) for (const name of boundNames(parameter)) declare(name, null);
  });
  while (pending.length) {
    const node = pending.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    const callee = node.type === "CallExpression" ? (node.callee as AnyNode) : null;
    const called = callee && ((callee.name ?? (callee.property as AnyNode | undefined)?.name) as string | undefined);
    if (FUNCTIONS.has(node.type)) functions.add(node);
    else if (node.type === "ParenthesizedExpression") pending.push(node.expression as AnyNode);
    else if (node.type === "ConditionalExpression") pending.push(node.consequent as AnyNode, node.alternate as AnyNode);
    else if (node.type === "LogicalExpression") pending.push(...(node.operator === "&&" ? [] : [node.left as AnyNode]), node.right as AnyNode);
    else if (called === "useCallback" && (node.arguments as AnyNode[])[0]) pending.push((node.arguments as AnyNode[])[0]);
    else if (node.type === "Identifier") {
      const [value, ...others] = values.get(node.name as string) ?? [];
      if (value && !others.length) pending.push(value); // a name declared twice may mean either one
    }
  }
  return [...functions];
}

export interface SceneScriptProblem { offset: number; message: string; hint: string }

/** What a scene's `draw` function uses that does not exist where it runs. `known` names are reported elsewhere. */
export function sceneScriptProblems(program: unknown, draw: AnyNode, known: (name: string) => boolean): SceneScriptProblem[] {
  const around = resolve(program as AnyNode).scopes.get(draw)?.parent ?? null; // what the function would see if it stayed where it is written
  const name = (draw.id as AnyNode | null | undefined)?.name, where = name ? `\`${name}\`` : "the `draw` function";
  const borrowed = new Set<string>(), page = new Set<string>(), unknown = new Set<string>(), first = new Map<Set<string>, number>();
  const note = (names: Set<string>, node: AnyNode, text = node.name as string) => { if (!first.has(names)) first.set(names, node.start); names.add(text); };
  // Names the function makes by assigning to them, as a sloppy script may, or asks for with `typeof` first.
  const handled = new Set<string>();
  let jsx: number | null = null;
  walk(draw, (node, parent) => {
    if (node.type === "AssignmentExpression" && node.operator === "=" && (node.left as AnyNode).type === "Identifier") handled.add((node.left as AnyNode).name as string);
    if (node.type === "UnaryExpression" && node.operator === "typeof" && (node.argument as AnyNode).type === "Identifier") handled.add((node.argument as AnyNode).name as string);
    // JSX has become `globalThis.React.createElement(…)` by now.
    if (jsx === null && node.type === "MemberExpression" && !node.computed && (node.object as AnyNode).type === "Identifier" && (node.object as AnyNode).name === "globalThis" && (node.property as AnyNode).name === "React" && parent?.type === "MemberExpression") jsx = node.start;
  });
  for (const node of resolve(draw).free) {
    const used = node.name as string, ready = SCENE_NAMES.has(used) || WORKER_NAMES.has(used);
    if (declaring(around, used) && !(ready && SAME_IN_SCENE.has(used))) note(borrowed, node);
    else if (ready || known(used) || handled.has(used)) continue;
    else note(PAGE_NAMES.has(used) || /^use[A-Z]/.test(used) ? page : unknown, node);
  }
  // A helper that has to move inside brings along what it uses itself, so one repair is enough.
  for (const moved of borrowed) {
    const value = declaring(around, moved)?.names.get(moved);
    if (value) for (const node of resolve(value).free) if (declaring(around, node.name as string) && node.name !== name) borrowed.add(node.name as string);
  }
  const list = (names: Set<string>) => { const all = [...names]; return all.slice(0, 20).join(", ") + (all.length > 20 ? ` and ${all.length - 20} more` : ""); };
  const problems: SceneScriptProblem[] = [];
  if (borrowed.size) problems.push({ offset: first.get(borrowed)!, message: `${where} uses names declared outside it, and it cannot see them where it runs: ${list(borrowed)}.`, hint: `Declare them inside ${where} (write a list both sides need twice), or send changing data in \`values\`.` });
  if (jsx !== null) problems.push({ offset: jsx, message: `JSX does not work inside ${where}.`, hint: "Write text in the scene with stage.label() or createPicture(), and put panels beside the <ThreeScene>." });
  if (page.size) problems.push({ offset: first.get(page)!, message: `These belong to the page and do not exist inside ${where}: ${list(page)}.`, hint: "Keep state and components in App: pass data in with `values`, and answer with send(name, data)." });
  if (unknown.size) problems.push({ offset: first.get(unknown)!, message: `These do not exist inside ${where}: ${list(unknown)}.`, hint: "A scene has THREE, the kit the guide lists and plain JavaScript. Define anything else inside the function." });
  return problems.sort((a, b) => a.offset - b.offset);
}
