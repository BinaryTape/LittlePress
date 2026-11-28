/**
 * Checks a pasted `ReportRequest` before the page sends it, so a typo is named next to the
 * box instead of costing a round trip. The rules follow Generation Core's `ReportRequest`
 * model (`report/models.py`): a question and a locale, then the material
 * the report is written from, which is the Host agent's own `answer`, the `data` its tools
 * returned in any JSON shape, or both. The Playground may also send a question alone: Cloud
 * then has the model answer it from its own knowledge first (signed in, live engine), so
 * the page does not refuse it. The service checks again and stays the authority,
 * answering 422 with its own reasons. The page names the common mistakes; it does not copy
 * every edge of the service's rules (see `text.ts`).
 *
 * Values are imported only from this folder, so Node can run the tests directly.
 */
import { hasText } from "./text.ts";

export type RequestProblem = {
  /**
   * A JSON path such as `sources[1].id`, or `$` for the whole text. A place inside `data` is
   * a JSON Pointer into `data`, as the service writes it: `/0/result`.
   */
  path: string;
  code:
    | "not_json"
    | "not_object"
    | "missing" // required, or of the wrong type
    | "blank" // text that is empty or only whitespace
    | "not_boolean"
    | "unknown_field"
    | "too_long"
    | "too_many"
    | "bad_name"
    | "duplicate"
    | "data_too_deep"
    | "data_not_finite";
  /** A limit, a name or the parser's message, depending on the code; never a value from `data`. */
  value?: string;
};

export type ParsedRequest = { ok: true; value: Record<string, unknown> } | { ok: false; problems: RequestProblem[] };

// Limits from generation-core report/models.py. `data` and `answer` have no
// size limit (decided 2026-10-10). `data` may nest 200 levels of objects and lists, counted
// as the service counts them: `data` itself is level 1.
export const requestLimits = {
  question: 1_000,
  instructions: 10_000,
  sources: 20,
  sourceLabel: 200,
  dataDepth: 200,
} as const;

const topFields = new Set(["question", "locale", "answer", "data", "instructions", "sources"]);
const sourceFields = new Set(["id", "label", "mock"]);
const sourceId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Length in characters, as Pydantic counts it (an emoji is one, not two UTF-16 units). */
function chars(value: string): number {
  return [...value].length;
}

/**
 * Whether `data` carries anything, as the service decides (`has_material`): null, {}, []
 * and blank text do not; any other value does, 0 and false too.
 */
function hasMaterialData(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  if (typeof value === "string") return hasText(value);
  return true;
}

/** Characters of `data` written as compact JSON: the size the request panel shows. */
export function dataChars(value: unknown): number {
  const text = JSON.stringify(value);
  return text === undefined ? 0 : chars(text);
}

/** One JSON Pointer reference token: `~` and `/` in a key are escaped. */
const pointerToken = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");

/**
 * What the service refuses inside `data`: more levels of objects and lists than it reads
 * (`data` itself is level 1), and numbers that are not finite. JSON has no such numbers, but
 * `JSON.parse` reads one too large for a double, such as 1e400, as Infinity, and
 * `JSON.stringify` would then send null in its place. Each number is named by its JSON
 * Pointer into `data`, in the order the data lists them; the number itself is never repeated.
 */
function dataProblems(value: unknown): RequestProblem[] {
  const notFinite: RequestProblem[] = [];
  let tooDeep = false;
  // A stack, not recursion: pasted JSON can nest deeper than the call stack allows.
  const stack: Array<{ value: unknown; depth: number; path: string }> = [{ value, depth: 1, path: "" }];
  while (stack.length > 0) {
    const { value: item, depth, path } = stack.pop() as { value: unknown; depth: number; path: string };
    if ((Array.isArray(item) || isRecord(item)) && depth > requestLimits.dataDepth) {
      tooDeep = true;
      continue;
    }
    if (typeof item === "number" && !Number.isFinite(item)) notFinite.push({ path: path || "/", code: "data_not_finite" });
    const children: Array<[string, unknown]> = Array.isArray(item)
      ? item.map((child, index) => [String(index), child])
      : isRecord(item) ? Object.entries(item) : [];
    // Last child first, so the first one is read first.
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const [key, child] = children[index];
      stack.push({ value: child, depth: depth + 1, path: `${path}/${pointerToken(key)}` });
    }
  }
  return tooDeep ? [{ path: "data", code: "data_too_deep", value: String(requestLimits.dataDepth) }, ...notFinite] : notFinite;
}

function unknownFields(value: Record<string, unknown>, allowed: Set<string>, path: string, problems: RequestProblem[]) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) problems.push({ path: path ? `${path}.${key}` : key, code: "unknown_field" });
  }
}

/** Optional text: null or missing is absent, and so is blank text, which the service drops. */
function optionalText(value: unknown, max: number | null, path: string, problems: RequestProblem[]) {
  if (value === undefined || value === null) return;
  if (typeof value !== "string") problems.push({ path, code: "missing" });
  else if (max !== null && chars(value) > max) problems.push({ path, code: "too_long", value: String(max) });
}

function checkSources(value: unknown, problems: RequestProblem[]) {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    problems.push({ path: "sources", code: "missing" });
    return;
  }
  if (value.length > requestLimits.sources) problems.push({ path: "sources", code: "too_many", value: String(requestLimits.sources) });
  const ids = new Set<string>();
  value.forEach((source, index) => {
    const at = `sources[${index}]`;
    if (!isRecord(source)) {
      problems.push({ path: at, code: "missing" });
      return;
    }
    unknownFields(source, sourceFields, at, problems);
    if (typeof source.id !== "string" || !sourceId.test(source.id)) problems.push({ path: `${at}.id`, code: "bad_name" });
    // The report names the source by its label, so it must say something.
    if (typeof source.label !== "string") problems.push({ path: `${at}.label`, code: "missing" });
    else if (chars(source.label) > requestLimits.sourceLabel) problems.push({ path: `${at}.label`, code: "too_long", value: String(requestLimits.sourceLabel) });
    else if (!hasText(source.label)) problems.push({ path: `${at}.label`, code: "blank" });
    // Only JSON true or false: "true", "yes" and 1 are refused, as the service refuses them.
    if (typeof source.mock !== "boolean") problems.push({ path: `${at}.mock`, code: "not_boolean" });
    if (typeof source.id === "string") {
      if (ids.has(source.id)) problems.push({ path: "sources", code: "duplicate", value: source.id });
      ids.add(source.id);
    }
  });
}

/**
 * Returns what is wrong with a parsed request; an empty list means the page may send it.
 * Problems are listed in the order of the request's fields.
 */
export function checkReportRequest(value: unknown): RequestProblem[] {
  if (!isRecord(value)) return [{ path: "$", code: "not_object" }];
  const problems: RequestProblem[] = [];
  unknownFields(value, topFields, "", problems);
  if (typeof value.question !== "string") problems.push({ path: "question", code: "missing" });
  else if (chars(value.question) > requestLimits.question) problems.push({ path: "question", code: "too_long", value: String(requestLimits.question) });
  else if (!hasText(value.question)) problems.push({ path: "question", code: "blank" });
  if (typeof value.locale !== "string" || chars(value.locale) < 2 || chars(value.locale) > 32) problems.push({ path: "locale", code: "missing" });
  optionalText(value.answer, null, "answer", problems);
  if (value.data !== undefined && value.data !== null) problems.push(...dataProblems(value.data));
  optionalText(value.instructions, requestLimits.instructions, "instructions", problems);
  checkSources(value.sources, problems);
  return problems;
}

/** Parses pasted text and checks it. A parse error keeps the parser's own message. */
export function parseReportRequest(text: string): ParsedRequest {
  if (!text.trim()) return { ok: false, problems: [{ path: "$", code: "missing" }] };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { ok: false, problems: [{ path: "$", code: "not_json", value: error instanceof Error ? error.message : String(error) }] };
  }
  const problems = checkReportRequest(value);
  return problems.length === 0 ? { ok: true, value: value as Record<string, unknown> } : { ok: false, problems };
}

/**
 * What `data` holds, in a few words. Tool results, the usual shape (`[{tool, arguments,
 * result}]`), are named by their tools; any other object by its top-level keys. `chars` is
 * its size as the service counts it.
 */
export type DataSummary =
  | { shape: "tools"; tools: Array<{ name: string; calls: number }>; chars: number }
  | { shape: "object"; keys: string[]; chars: number }
  | { shape: "list"; items: number; chars: number }
  | { shape: "value"; chars: number };

/** A request as the page lists it next to a preset: what it asks and what it hands over. */
export type RequestSummary = {
  question: string | null;
  locale: string | null;
  /** The answer the Host agent already wrote, possibly unfinished. */
  answer: string | null;
  instructions: string | null;
  /** Null when `data` carries nothing (missing, null, {}, [] or blank text). */
  data: DataSummary | null;
  /**
   * One entry per item of `sources`, none left out. `label` is null when the item has no
   * label text, and `id` when it has no id, so the panel can still list it.
   */
  sources: Array<{ label: string | null; id: string | null; mock: boolean }>;
};

function textOrNull(value: unknown): string | null {
  return hasText(value) ? value : null;
}

function describeData(value: unknown): DataSummary | null {
  if (!hasMaterialData(value)) return null;
  const size = dataChars(value);
  if (Array.isArray(value)) {
    const calls = value.every((item) => isRecord(item) && hasText(item.tool));
    if (!calls) return { shape: "list", items: value.length, chars: size };
    const tools: Array<{ name: string; calls: number }> = [];
    for (const item of value as Array<{ tool: string }>) {
      const known = tools.find((tool) => tool.name === item.tool);
      if (known) known.calls += 1;
      else tools.push({ name: item.tool, calls: 1 });
    }
    return { shape: "tools", tools, chars: size };
  }
  if (isRecord(value)) return { shape: "object", keys: Object.keys(value), chars: size };
  return { shape: "value", chars: size };
}

/**
 * Reads the parts of a request the page shows. It never throws: a field that is missing or
 * of the wrong type is left out, since `checkReportRequest` is what names such problems. A
 * source is never left out: a preset's request is shown before it is checked, and a source
 * missing from the list would look like one the report does not name.
 */
export function describeReportRequest(value: unknown): RequestSummary {
  const request = isRecord(value) ? value : {};
  const sources: unknown[] = Array.isArray(request.sources) ? request.sources : [];
  return {
    question: textOrNull(request.question),
    locale: textOrNull(request.locale),
    answer: textOrNull(request.answer),
    instructions: textOrNull(request.instructions),
    data: describeData(request.data),
    sources: sources.map((source) => (isRecord(source)
      ? { label: textOrNull(source.label), id: textOrNull(source.id), mock: source.mock === true }
      : { label: null, id: null, mock: false })),
  };
}
