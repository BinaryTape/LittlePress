// Writes an Aegis program into a conversation (Aegis Live): asks a model for it, checks it, has it
// repaired, and hands it over. The one copy of that loop, for every place that runs it.
//
// It never calls a model. `startLive` and `advanceLive` answer with the next prompt to send, or
// with the finished program, or with why there is none; the caller sends the prompt with whatever
// model it has and passes the answer back. Everything between two calls is in `state`, plain JSON
// the caller keeps, so nothing is lost when the process ends or a web view is reloaded in between.
//
// The model is asked for two blocks (live-program-rules.md): a ```json description (title, usage,
// and the inputs the Host may change) and a ```jsx program that reads those inputs with
// `useHostState()`. A change to a program can be answered with SEARCH/REPLACE edits instead.
import type { UiCheckRequest, UiCheckResult, UiDiagnostic } from "./types.js";

export type LiveSpec = Record<string, unknown>;

/** An input the Host may change, typed and bounded. `enum` is a string with `options`. */
export interface LiveInput {
  name: string;
  type: "number" | "string" | "boolean" | "enum";
  value: number | string | boolean;
  description: string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
}

/**
 * How much is asked of a program.
 *
 * - `service`: a change is written as edits first; a program without inputs is asked for again; one
 *   that passes the check but breaks the screen's rules (`lintSource`, unsupported tags,
 *   `percentProblems`) is rewritten once.
 * - `device`: one request and at most one more, for a repair or for `percentProblems`. The front desk of the demo apps does not say
 *   whether a request changes the program on screen, so the model decides, and writes it whole.
 */
export type LivePolicy = "service" | "device";

export interface LiveRequest {
  policy: LivePolicy;
  request: string;
  /** What the agent adds to the request: facts it looked up. */
  context?: string;
  /** The person's language, `en` or `zh`. */
  language?: string | null;
  /** The person's own words, which can hold a wish the request lost. */
  words?: string;
  /** The program on screen, for a request that changes it. */
  base?: { spec: LiveSpec; source: string; sceneScripts?: boolean } | null;
  /** Inputs of `base` with the values the person set; a new version starts from them. */
  values?: LiveInput[];
  /** Added after the guide and the rules: who the screen is for. */
  addendum?: string;
  /** Limits for `lintSource`. */
  checks?: LiveChecks;
  /** The Host mounts programs with `sceneScripts` on, so a new one may draw with three.js. */
  sceneScripts?: boolean;
}

export interface LiveChecks {
  min_font_px?: unknown;
  max_steps?: unknown;
}

export type LiveStep = "write" | "revise" | "rewrite_whole" | "rewrite" | "fix" | "polish";

interface Passed {
  compiled: string;
  runtimeVersion: string;
  sceneScripts: boolean;
  unsupported: UiCheckResult["unsupported"];
}

/** Everything the loop knows between two model calls. Opaque to the caller. */
export interface LiveState {
  request: LiveRequest;
  step: LiveStep;
  draft?: Draft;
  inputs: LiveInput[];
  /** `changes` of the first answer: a repair rewrites the program but may not say what changed. */
  changes?: unknown;
  /** The program that works while a rewrite for the screen's rules is on its way. */
  passed?: Passed;
}

export interface LiveProgram {
  /** At most 60 characters; empty when the description has none. */
  title: string;
  usage: string[];
  /** What a new version says it changed; empty for a new program. */
  changes: string[];
  inputs: LiveInput[];
  /** Declared ports and starting state. */
  hostMeta: LiveHostMeta;
  spec: LiveSpec;
  source: string;
  compiled: string;
  runtimeVersion: string;
  sceneScripts: boolean;
}

export interface LiveHostMeta {
  inputs: Record<string, { type: string; nullable: false }>;
  outputs: Record<string, never>;
  actions: Record<string, never>;
  state: { revision: number; inputs: Record<string, unknown> };
}

export type LiveNext =
  | { kind: "model"; step: LiveStep; system: string; prompt: string; maxTokens: number; state: LiveState }
  | { kind: "ready"; program: LiveProgram }
  /** `about`: whether the model's answer, the program in it, or the checker is at fault. */
  | { kind: "failed"; about: "answer" | "program" | "checker"; reason: string };

export interface LiveTexts {
  /** authoring-guide.md, with three-scene-guide.md in place of its 3D section for scene scripts. */
  guide: string;
  /** live-program-rules.md */
  rules: string;
  /** live-scene-rule.md */
  sceneRule: string;
}

export interface LiveHost {
  texts(sceneScripts: boolean): Promise<LiveTexts>;
  check(request: UiCheckRequest): Promise<UiCheckResult>;
  /** A check is about to run. */
  checking?(): void;
  /** What was just found, for a log. `answer`: about the model answer passed in. */
  mark?(step: string, fields: Record<string, unknown>): void;
}

// Tokens one answer may use, thinking included. A new version repeats the whole program with more
// in it, and a thinking model (deepseek-flash) spends part of the budget before writing: at its
// default (high) effort it thinks 9k to 12k tokens before a calculator or a checklist, and ran out
// of 16k on a game and a timer; editing a program once took over 24k.
export const LIVE_MAX_TOKENS = 32_000;
const MAX_INPUTS = 6;
const MAX_CHANGES = 4;

const LANGUAGES: Readonly<Record<string, string>> = { en: "English", zh: "Chinese" };

export const EDIT_RULES = `Answer with a \`\`\`json block and then your edits to the program, nothing else.

1. The \`\`\`json block: the whole description of the new version, as for a new program (\`title\` unchanged unless the change asks for another, \`usage\`, every input in \`inputs\`), and \`changes\`: one to four short lines in the person's language, each naming one thing you changed, such as "Added a 6-hour temperature line".
2. Each edit, exactly in this form:
<<<<<<< SEARCH
lines copied exactly from the program on screen
=======
the lines that take their place
>>>>>>> REPLACE

Copy into SEARCH only a few lines, enough to match one place in the program. Edits apply in order, each to the program as the edits before it left it. To add something, SEARCH for the lines where it goes and repeat them in REPLACE together with the new lines. Change only what the change asks: everything else stays as it is, including the names and meaning of the inputs.`;

/** A new version written whole: when the edits did not fit the program, and for repairs. */
export const REVISE_RULES = `Answer with both blocks again, with the whole new program, not only the changed lines. Keep everything the change does not mention as it is: the \`title\` (do not add the change to it), the data, the words, the colours, and the names and meaning of the inputs (add an input the change needs; drop one only when the change removes it). In the \`\`\`json block, also give \`changes\`: one to four short lines in the person's language, each naming one thing you changed, such as "Added a 6-hour temperature line".`;

const INPUTS_RULE = "Answer with both blocks. The ```json block must list in `inputs` the values a person may want to change by voice (at least one), named with English ASCII identifiers such as length_m, and the program must read them with useHostState() under those names.";

const CHANGE_OR_NEW = "The program on screen now is below. If the request is about it (a change, a fix, something to add), write its new version: keep everything the request does not mention as it is, including the title and the names and meaning of the inputs. Otherwise write a new program.";

// ---- Reading an answer ---------------------------------------------------------------------------

/** The answer cannot be used at all. */
export class LiveAnswerError extends Error {}
/** The edits of a new version do not fit the program: have it written whole instead. */
export class LiveEditError extends LiveAnswerError {}

export interface Draft {
  spec: LiveSpec;
  source: string;
}

const FENCE = /```[ \t]*([A-Za-z0-9_+-]*)[^\n]*\n(.*?)(?:\n```|$)/gs;
const DESCRIPTION = new Set(["json", "json5", "jsonc"]);
const CODE = new Set(["", "jsx", "tsx", "js", "javascript", "react"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON as models write it: tolerates // comments and trailing commas. */
function looseJson(body: string): unknown {
  for (const text of [body, body.replace(/(^|[,{[\s])\/\/[^\n]*/g, "$1").replace(/,(\s*[}\]])/g, "$1")]) {
    try {
      return JSON.parse(text);
    } catch {
      // Try the text without comments and trailing commas, then give up.
    }
  }
  return undefined;
}

/**
 * The description and the program in a model answer. A fenced block that reads as a JSON object
 * describing the program is the description, whatever its language tag.
 */
export function parseAnswer(text: string): Draft {
  let spec: LiveSpec | undefined;
  let source = "";
  for (const [, tag = "", content = ""] of text.matchAll(FENCE)) {
    const language = tag.toLowerCase(), body = content.trim();
    if (spec === undefined && (DESCRIPTION.has(language) || body.startsWith("{"))) {
      const parsed = looseJson(body);
      if (isObject(parsed) && ("inputs" in parsed || "title" in parsed)) {
        spec = parsed;
        continue;
      }
    }
    if (CODE.has(language) && body.length > source.length) source = body;
  }
  if (!source) throw new LiveAnswerError("the model wrote no program");
  return { spec: spec ?? {}, source };
}

// Each marker is a whole line, so `// =======` inside the program is not taken for one.
const EDIT = /^<{5,9} ?SEARCH[ \t]*\n(.*?)\n?^={5,9}[ \t]*\n(.*?)\n?^>{5,9} ?REPLACE[ \t]*$/gms;
const SEARCH_MARKER = /^<{3,}\s*SEARCH/gm;
const ANY_MARKER = /^(?:<{5,9} ?SEARCH|={5,9}|>{5,9} ?REPLACE)[ \t]*$/m;

const trimLines = (text: string) => text.replace(/^\n+|\n+$/g, "");

/** Where `search` stands in `source` as whole lines; part of a line (`total` in `subtotal`) is no match. */
function wholeLinePlaces(source: string, search: string): number[] {
  const places: number[] = [];
  for (let at = source.indexOf(search); at >= 0; at = source.indexOf(search, at + search.length)) {
    const end = at + search.length;
    if ((at === 0 || source[at - 1] === "\n") && (end === source.length || source[end] === "\n" || source[end - 1] === "\n")) places.push(at);
  }
  return places;
}

/**
 * Applies SEARCH/REPLACE edits in order. Each must match exactly one place: as written, or else
 * line by line with the spaces around each line ignored (models re-indent).
 */
export function applyEdits(source: string, edits: readonly (readonly [string, string])[]): string {
  edits.forEach(([search, replace], index) => {
    const number = index + 1;
    if (!search.trim()) throw new LiveEditError(`edit ${number} has nothing to search for`);
    const places = wholeLinePlaces(source, search);
    if (places.length > 1) throw new LiveEditError(`edit ${number} matches ${places.length} places in the program`);
    if (places.length === 1) {
      source = source.slice(0, places[0]) + replace + source.slice(places[0]! + search.length);
      return;
    }
    const lines = source.split("\n");
    const wanted = trimLines(search).split("\n").map((line) => line.trim());
    const hits: number[] = [];
    for (let at = 0; at + wanted.length <= lines.length; at += 1) {
      if (wanted.every((line, offset) => lines[at + offset]!.trim() === line)) hits.push(at);
    }
    if (hits.length !== 1) throw new LiveEditError(`edit ${number} matches ${hits.length ? `${hits.length} places` : "no place"} in the program`);
    const added = trimLines(replace);
    lines.splice(hits[0]!, wanted.length, ...(added ? added.split("\n") : []));
    source = lines.join("\n");
  });
  return source;
}

/**
 * The description and the program of a new version written as edits to `base`. Inputs of `base`
 * the description leaves out are kept while the program still names them.
 */
export function parseEdits(answer: string, base: Draft): Draft {
  const text = answer.replaceAll("\r\n", "\n");
  const edits = [...text.matchAll(EDIT)].map(([, search = "", replace = ""]) => [search, replace] as const);
  if (!edits.length) throw new LiveEditError("the answer has no edits");
  // A block written wrong would be dropped silently, and its change claimed all the same.
  if ([...text.matchAll(SEARCH_MARKER)].length !== edits.length) throw new LiveEditError("an edit block is not written in the SEARCH/REPLACE form");
  let spec: LiveSpec = {};
  for (const [, , content = ""] of text.matchAll(FENCE)) {
    const body = content.trim();
    const parsed = body.startsWith("{") ? looseJson(body) : undefined;
    if (isObject(parsed) && ("inputs" in parsed || "title" in parsed || "changes" in parsed)) {
      spec = parsed;
      break;
    }
  }
  const source = applyEdits(base.source, edits);
  if (source === base.source) throw new LiveEditError("the edits change nothing");
  if (ANY_MARKER.test(source)) throw new LiveEditError("an edit marker was left in the program");
  const { changes: _changes, ...kept } = base.spec;
  const merged: LiveSpec = { ...kept, ...spec };
  if (isObject(base.spec.inputs) && isObject(spec.inputs)) {
    const declared = spec.inputs;
    const stillRead = Object.entries(base.spec.inputs).filter(([name]) => !Object.hasOwn(declared, name) && names(source, name));
    merged.inputs = { ...Object.fromEntries(stillRead), ...declared };
  }
  return { spec: merged, source };
}

/** Whether `source` has `name` as a whole word, in any script. */
function names(source: string, name: string): boolean {
  const escaped = name.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "u").test(source);
}

// ---- Inputs ----------------------------------------------------------------------------------------

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
/** The first `limit` characters; a character outside the BMP is never cut in half. */
const first = (text: string, limit: number) => Array.from(text).slice(0, limit).join("");

/** The declared inputs the Host may rely on, typed and bounded. */
export function cleanInputs(raw: unknown): LiveInput[] {
  if (!isObject(raw)) return [];
  const cleaned: LiveInput[] = [];
  for (const [name, port] of Object.entries(raw).slice(0, MAX_INPUTS)) {
    if (!NAME.test(name) || !isObject(port)) continue;
    const { type, value } = port;
    if ((type !== "number" && type !== "string" && type !== "boolean") || typeof value !== type) continue;
    const item: LiveInput = {
      name, type, value: value as LiveInput["value"],
      description: port.description === undefined ? "" : first(typeof port.description === "string" ? port.description : JSON.stringify(port.description), 80),
    };
    if (type === "number") {
      for (const key of ["min", "max", "step"] as const) {
        const bound = port[key];
        if (typeof bound === "number") item[key] = bound;
      }
    }
    if (type === "string" && Array.isArray(port.options)) {
      const options = port.options.filter((option): option is string => typeof option === "string").slice(0, 12);
      if (options.length) Object.assign(item, { type: "enum", options });
    }
    cleaned.push(item);
  }
  return cleaned;
}

/**
 * A new version of a program starts from the values the person set on the old one: an input of the
 * same name and type keeps its value, within the new bounds and choices.
 */
export function keepValues(inputs: readonly LiveInput[], earlier: readonly LiveInput[]): LiveInput[] {
  const before = new Map(earlier.map((item) => [item.name, item]));
  return inputs.map((item) => {
    const old = before.get(item.name);
    if (!old || old.type !== item.type) return item;
    const { value } = old;
    const fits = item.type === "number"
      ? typeof value === "number" && Number.isFinite(value) && !(item.min !== undefined && value < item.min) && !(item.max !== undefined && value > item.max)
      : item.type === "enum" ? (item.options ?? []).includes(value as string) : typeof value === item.type;
    return fits ? { ...item, value } : item;
  });
}

export function hostMeta(inputs: readonly LiveInput[]): LiveHostMeta {
  return {
    inputs: Object.fromEntries(inputs.map((item) => [item.name, { type: item.type === "enum" ? "string" : item.type, nullable: false as const }])),
    outputs: {},
    actions: {},
    state: { revision: 0, inputs: Object.fromEntries(inputs.map((item) => [item.name, item.value])) },
  };
}

// ---- Rules of a screen -----------------------------------------------------------------------------

const DEFAULT_MIN_FONT_PX = 13;
/** The runtime's default body size: 1rem / 1em at the top level. */
const RUNTIME_BODY_PX = 15;
const FONT_SIZE = /(?:fontSize|font-size)\s*[:=]\s*\{?\s*['"]?(\d*\.?\d+)\s*(px|rem|em)?['"]?/g;
const PICTURE_TAG = /<(svg|canvas)\b([^<>]*?)\/?>/gs;

/** To one decimal, a tie to the even digit: 0.75rem is 11.25px and reads as 11.2px. */
function tenth(value: number): number {
  return value % 1 === 0.25 ? Math.floor(value) + 0.2 : Number(value.toFixed(1));
}

/**
 * Accessibility problems that can be read from the program text, as sentences for a repair.
 *
 * Rough on purpose: it reads literal font sizes and the opening tags of pictures; inherited sizes,
 * layout and real button heights are only measurable in a browser.
 */
export function lintSource(source: string, inputs: readonly LiveInput[], checks: LiveChecks = {}): string[] {
  const problems: string[] = [];
  const minimum = checks.min_font_px === undefined ? DEFAULT_MIN_FONT_PX : checks.min_font_px;
  if (typeof minimum === "number") {
    const sizes = [...source.matchAll(FONT_SIZE)].map(([, size, unit]) => Number(size) * (unit === "rem" || unit === "em" ? RUNTIME_BODY_PX : 1));
    const small = [...new Set(sizes.filter((size) => size < minimum).map(tenth))].sort((a, b) => a - b);
    if (small.length) {
      problems.push(`Font sizes ${small.slice(0, 5).map((size) => `${size}px`).join(", ")} are below the minimum of ${minimum}px for this screen; make every text, including labels inside SVG and badges, at least ${minimum}px, written in px.`);
    }
  }
  const unlabeled = [...source.matchAll(PICTURE_TAG)].filter(([, , attributes = ""]) =>
    !attributes.includes("aria-hidden") && !(attributes.includes("role") && attributes.includes("aria-label"))).length;
  if (unlabeled) {
    problems.push(`${unlabeled} <svg>/<canvas> picture(s) have no role="img" with an aria-label saying what they show (or aria-hidden="true" if purely decorative).`);
  }
  if (typeof checks.max_steps === "number" && Number.isInteger(checks.max_steps)) {
    const step = inputs.find((item) => item.name === "step");
    if (!step) problems.push("Declare the current step as an adjustable input named `step` (number, from 1).");
    else if (step.max !== undefined && step.max > checks.max_steps) problems.push(`The guide has ${step.max} steps; use at most ${checks.max_steps}.`);
  }
  return problems;
}

/** A percentage as the page shows it: `4500%`, `4,500 %`. No lookbehind: a web view before iOS 16.4 cannot read one. */
const PERCENTAGE = /(?:^|[^\d.,])(\d[\d,]*(?:\.\d+)?)\s*[%％]/g;
const SAYS_PERCENT = /percent|pct|[%％]|百分/i;
/** Below this, a hundred times the value can be meant: a size of 2 shown as 200%. */
const LEAST_PERCENT = 10;

/**
 * The page starts with an input a hundred times too large: the program took 45, which is 45%, for a
 * fraction. Such a program runs without an error, and may be right again once a control is moved.
 */
export function percentProblems(inputs: readonly LiveInput[], check: Pick<UiCheckResult, "smoke">): string[] {
  const shown = [...(check.smoke?.text ?? "").matchAll(PERCENTAGE)].map(([, digits = ""]) => Number(digits.replaceAll(",", "")));
  return inputs.flatMap(({ name, type, value, max, description }) => {
    if (type !== "number" || typeof value !== "number" || value < LEAST_PERCENT) return [];
    if (max !== 100 && !SAYS_PERCENT.test(`${name} ${description}`)) return [];
    const wrong = shown.find((number) => Math.abs(number - value * 100) <= 0.5);
    if (wrong === undefined) return [];
    return [`The screen starts with ${wrong}% although the input \`${name}\` is ${value}, which is already a percentage. The program uses it as a fraction somewhere: divide it by 100 everywhere a fraction is needed, the starting values of \`useState\` and \`useRef\` included, and check every number, colour and warning worked out from it.`];
  });
}

type Unsupported = Pick<UiCheckResult, "unsupported">;

/** Tags the display does not have hold code, not content: their text would be shown as text. */
const CODE_TAGS = new Set(["style", "script"]);

/** The tags the trial run found the display does not have (each becomes an inert container). */
function unsupportedTags(check: Unsupported): string[] {
  return [...new Set((check.unsupported ?? []).map((item) => item.what))].filter((what) => what.startsWith("tag:")).map((what) => what.slice(4)).sort();
}

/** The program writes <style> or <script>: their text would appear on screen. */
function showsCode(check: Unsupported): boolean {
  return unsupportedTags(check).some((tag) => CODE_TAGS.has(tag));
}

export function unsupportedProblems(check: Unsupported): string[] {
  const tags = unsupportedTags(check);
  const code = tags.filter((tag) => CODE_TAGS.has(tag)).map((tag) => `<${tag}>`);
  const other = tags.filter((tag) => !CODE_TAGS.has(tag)).map((tag) => `<${tag}>`);
  const problems: string[] = [];
  if (code.length) problems.push(`${code.join(" and ")} are not available: the text inside would appear on screen. Put CSS in each element's \`style\` prop; there is no style sheet, no @keyframes and no \`animation\`: animate with \`transition\` on a state change, or with useFrame.`);
  if (other.length) problems.push(`${other.join(", ")} are not available and become empty containers: use the elements and components the guide lists.`);
  return problems;
}

// ---- Prompts ---------------------------------------------------------------------------------------

/** One line, with a space after each comma and colon. */
function spacedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(spacedJson).join(", ")}]`;
  if (isObject(value)) return `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${spacedJson(item)}`).join(", ")}}`;
  return JSON.stringify(value);
}

function blocks({ policy }: LiveRequest, draft: Draft): string {
  return `\`\`\`json\n${policy === "service" ? spacedJson(draft.spec) : JSON.stringify(draft.spec)}\n\`\`\`\n\`\`\`jsx\n${draft.source}\n\`\`\``;
}

/** A changed screen keeps the kind of 3D it has: the guide for one kind says nothing of the other. */
function writesScenes({ base, sceneScripts }: LiveRequest): boolean {
  return base && (base.sceneScripts || base.source.includes("Scene3D")) ? base.sceneScripts === true : sceneScripts === true;
}

/** What is asked, before the rules for the form of this answer. */
function ask(request: LiveRequest, texts: LiveTexts): string {
  const { base, language, context } = request;
  const words = request.words?.trim() ?? "";
  const scene = writesScenes(request) && !base ? `\n\n${trimLines(texts.sceneRule)}` : "";
  // The request reaches here in the agent's words, which are sometimes not the person's language;
  // name the person's language, and give their own words so that an explicit wish (another
  // language, two languages, a word kept as written) can win over it.
  if (request.policy === "device") {
    let prompt = request.request;
    if (base) prompt += `\n\n${CHANGE_OR_NEW}\n${blocks(request, base)}`;
    prompt += `\n\nThe person's language: ${language === "zh" ? "Chinese" : "English"}.`;
    if (words && words !== request.request) prompt += ` Their own words: "${words}"`;
    return `${prompt}${scene}\n\n${INPUTS_RULE}`;
  }
  let prompt = context ? `${request.request}\n\nContext: ${context}` : request.request;
  if (base) prompt = `Change the program below. The change: ${prompt}`;
  if (language && Object.hasOwn(LANGUAGES, language)) {
    prompt += `\n\nThe person's language: ${LANGUAGES[language]}.`;
    if (words) prompt += ` Their own words: "${words}"`;
  }
  prompt += scene;
  if (base) prompt += `\n\nThe program on screen now:\n${blocks(request, base)}`;
  return prompt;
}

const bullets = (items: readonly string[]) => items.map((item) => `- ${item}`).join("\n");

async function call(state: LiveState, host: LiveHost, problems: readonly string[] = []): Promise<LiveNext> {
  const { request, step, draft } = state;
  const texts = await host.texts(writesScenes(request));
  let prompt = ask(request, texts);
  // Every answer to a change but the edits holds the whole program, so it reads the rules for that.
  if (request.policy === "service" && request.base) prompt += `\n\n${step === "revise" ? EDIT_RULES : REVISE_RULES}`;
  if (step === "rewrite") prompt += `\n\n${INPUTS_RULE}`;
  if (draft && step === "fix") {
    prompt += `\n\nYour last program did not pass the check:\n${bullets(problems)}\n\nYour last answer:\n${blocks(request, draft)}\n\nFix it and answer again with both blocks.`;
  }
  if (draft && step === "polish") {
    prompt += `\n\nYour program works, but breaks these rules for this screen:\n${bullets(problems)}\n\nYour last answer:\n${blocks(request, draft)}\n\nFix them and answer again with both blocks.`;
  }
  const system = `${texts.guide}\n\n${trimLines(texts.rules)}${request.addendum ?? ""}`;
  return { kind: "model", step, system, prompt, maxTokens: LIVE_MAX_TOKENS, state };
}

// ---- The loop --------------------------------------------------------------------------------------

/** What to send the model first. */
export function startLive(request: LiveRequest, host: LiveHost): Promise<LiveNext> {
  return call({ request, step: request.policy === "service" && request.base ? "revise" : "write", inputs: [] }, host);
}

/** What to do with the model's `answer` to the last call. */
export async function advanceLive(state: LiveState, answer: string, host: LiveHost): Promise<LiveNext> {
  const { request, step } = state;
  const service = request.policy === "service";
  const values = request.values ?? [];
  const mark = (name: string, fields: Record<string, unknown> = {}) => host.mark?.(name, fields);

  let draft: Draft;
  try {
    draft = step === "revise" && request.base ? parseEdits(answer, request.base) : parseAnswer(answer);
  } catch (error) {
    if (error instanceof LiveEditError) {
      mark("edits_failed", { reason: first(error.message, 160) });
      return call({ ...state, step: "rewrite_whole" }, host);
    }
    if (error instanceof LiveAnswerError) {
      if (step !== "polish") return { kind: "failed", about: "answer", reason: error.message };
      // The program before the rewrite works.
      mark("polish_failed", { reason: first(error.message, 160), answer: true });
      return ready(state, state.passed!);
    }
    throw error;
  }

  const declared = cleanInputs(draft.spec.inputs);
  if (step === "polish") return polished(state, draft, declared, host);
  if (step === "fix") mark("repair", { answer: true });
  else if (step === "rewrite") mark("model_again", { answer: true });
  else mark("model", step === "revise" ? { edits: true, answer: true } : { answer: true });

  const next: LiveState = { request, step, draft, inputs: keepValues(declared, values), changes: state.changes };
  if (step === "write" || step === "revise" || step === "rewrite_whole") {
    next.changes = draft.spec.changes;
    if (service && !declared.length) {
      // Nothing the voice model could change: ask once more, naming the rule.
      mark("no_inputs", { spec_keys: Object.keys(draft.spec).sort() });
      return call({ ...next, step: "rewrite" }, host);
    }
  }
  // A repair that lost the description still has the inputs the program was written with.
  if (step === "fix" && service && !declared.length) next.inputs = state.inputs;

  const check = await run(draft, next.inputs, request, host);
  mark(step === "fix" ? "recheck" : "check", { status: check?.status ?? "error" });
  if (!check) return noVerdict(request);
  if (check.status === "invalid" && step !== "fix") return call({ ...next, step: "fix" }, host, checkProblems(request, check));
  if (check.status !== "ok" || check.compiled === undefined) return refused(request, check);

  const passed: Passed = {
    compiled: check.compiled, runtimeVersion: check.target.runtimeVersion,
    sceneScripts: check.sceneScripts === true, unsupported: check.unsupported,
  };
  const problems = screenProblems(request, draft, next.inputs, check);
  if (service) mark("lint", { problems: problems.length });
  // One rewrite for rules; a second only when the program would show code as text.
  if (problems.length && ((service && showsCode(check)) || step !== "fix")) return call({ ...next, step: "polish", passed }, host, problems);
  return ready(next, passed);
}

/** The rewrite for the screen's rules: kept when it passes the check, else the program before it. */
async function polished(state: LiveState, draft: Draft, declared: LiveInput[], host: LiveHost): Promise<LiveNext> {
  const { request } = state;
  host.mark?.("repair", { reason: "lint", answer: true });
  const inputs = declared.length ? keepValues(declared, request.values ?? []) : state.inputs;
  const check = await run(draft, inputs, request, host);
  host.mark?.("recheck", { status: check?.status ?? "error" });
  if (check?.status !== "ok" || check.compiled === undefined) return ready(state, state.passed!);
  host.mark?.("lint_again", { problems: screenProblems(request, draft, inputs, check).length });
  return ready({ ...state, draft, inputs }, {
    compiled: check.compiled, runtimeVersion: check.target.runtimeVersion,
    sceneScripts: check.sceneScripts === true, unsupported: check.unsupported,
  });
}

/** The verdict on a program, tried from its starting values; null when the checker itself failed. */
async function run(draft: Draft, inputs: readonly LiveInput[], request: LiveRequest, host: LiveHost): Promise<UiCheckResult | null> {
  host.checking?.();
  try {
    return await host.check({ source: `${draft.source}\n`, ...(inputs.length ? { state: hostMeta(inputs).state } : {}), sceneScripts: writesScenes(request) });
  } catch {
    return null;
  }
}

function screenProblems(request: LiveRequest, draft: Draft, inputs: readonly LiveInput[], check: UiCheckResult): string[] {
  const wrong = percentProblems(inputs, check);
  // Each rewrite costs the person of a phone a call with their own key: only for wrong numbers.
  return request.policy === "device" ? wrong : [...lintSource(draft.source, inputs, request.checks), ...unsupportedProblems(check), ...wrong];
}

function describe(item: Partial<UiDiagnostic>, policy: LivePolicy): string {
  const where = item.line ? `line ${item.line}: ` : "";
  if (policy === "service") return `${where}${item.message ?? ""}${item.hint ? `（${item.hint}）` : ""}`.trim();
  return `${where}${item.message ?? ""}${item.hint ? ` (${item.hint})` : ""}`.slice(0, 400);
}

/** What the checker refused, as the model reads it. */
function checkProblems({ policy }: LiveRequest, check: UiCheckResult): string[] {
  if (policy === "service") {
    const problems = check.diagnostics.slice(0, 12).map((item) => describe(item, policy));
    return problems.length ? problems : ["(the checker gave no reason)"];
  }
  const errors = check.diagnostics.filter((item) => item.severity === "error");
  return errors.length ? errors.slice(0, 5).map((item) => describe(item, policy)) : [""];
}

function noVerdict({ policy }: LiveRequest): LiveNext {
  return { kind: "failed", about: "checker", reason: policy === "service" ? "the checker failed" : "the program did not pass the check: CHECKER_FAILED" };
}

function refused(request: LiveRequest, check: UiCheckResult): LiveNext {
  if (request.policy === "device" && check.status !== "invalid") return noVerdict(request);
  const found = request.policy === "service" ? check.diagnostics.slice(0, 1).map((item) => describe(item, "service")) : checkProblems(request, check);
  return { kind: "failed", about: "program", reason: `the program did not pass the check: ${found[0] || check.status}` };
}

function lines(raw: unknown, limit = Infinity): string[] {
  const list = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : [];
  return list.filter((line): line is string => typeof line === "string").map((line) => first(line, 120)).slice(0, limit);
}

function ready({ request, draft, inputs, changes }: LiveState, passed: Passed): LiveNext {
  if (request.policy === "service" && showsCode(passed)) {
    // Never hand over a program whose CSS or script would be shown to the person as text.
    return { kind: "failed", about: "program", reason: "the program writes <style> or <script>, whose text would show on screen" };
  }
  const { source } = draft!;
  const spec = request.policy === "service" && request.base && !("changes" in draft!.spec) && changes !== undefined && changes !== null
    ? { ...draft!.spec, changes } : draft!.spec;
  const { unsupported: _unsupported, ...compiled } = passed;
  return {
    kind: "ready",
    program: {
      title: typeof spec.title === "string" ? first(spec.title, 60) : "",
      usage: lines(spec.usage, 3),
      changes: request.base ? lines(spec.changes).filter((line) => line.trim()).slice(0, MAX_CHANGES) : [],
      inputs, hostMeta: hostMeta(inputs), spec, source, ...compiled,
    },
  };
}
