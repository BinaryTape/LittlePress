/**
 * Checks a report before the page shows it, whether it is a preset's saved result or one
 * the service just generated. The generated `ReportDocument` type says what a report
 * looks like; it checks nothing at run time, so every document goes through
 * `checkReportDocument` and `acceptReportDocument`. Text counts as blank when trimming leaves
 * nothing (`text.ts`).
 *
 * Values are imported only from this folder, so Node can run the tests directly.
 */
import type { ReportDocument } from "@littlepress/playground-contracts/report-document";
import { hasText } from "./text.ts";

/** One thing wrong with a report file. `path` is a JSON path such as `sections[2].target`. */
export type ReportProblem = {
  path: string;
  code:
    | "missing" // required, or of the wrong type
    | "unsupported_version"
    | "duplicate"
    | "other_surface"
    | "target_missing"
    | "target_not_heading"
    | "target_repeated"
    | "target_text_differs"
    | "target_out_of_order"
    | "title_repeated";
  value?: string;
};

export type ReportLoadFailure =
  /** The preset catalog could not be fetched. */
  | { kind: "list_unreachable"; status: number | null }
  /** The preset catalog is not JSON or lacks a field the page uses. */
  | { kind: "list_invalid" }
  | { kind: "unknown_sample"; id: string }
  /** The preset has an input but no saved result yet. */
  | { kind: "no_result"; id: string }
  | { kind: "not_json"; path: string }
  | { kind: "invalid"; path: string; problems: ReportProblem[] }
  | { kind: "body_unreadable"; path: string };

/** What the page's renderer made of the body; used to confirm it can draw every target. */
export type ReadBody = (body: unknown) => { surfaceId: string | null; components: Readonly<Record<string, unknown>> } | null;

export type Loaded<T> = { ok: true; value: T } | { ok: false; failure: ReportLoadFailure };

export type ReportFetch = (url: string, init: { signal?: AbortSignal; cache: RequestCache }) => Promise<Response>;

const headingRole = "title";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Component = Record<string, unknown> & { id: string };

function bodyComponents(messages: unknown[], surfaceId: string, problems: ReportProblem[]): Map<string, Component> {
  const components = new Map<string, Component>();
  messages.forEach((message, index) => {
    if (!isRecord(message)) {
      problems.push({ path: `body.messages[${index}]`, code: "missing" });
      return;
    }
    for (const [operation, body] of Object.entries(message)) {
      if (operation === "version" || !isRecord(body)) continue;
      if (body.surfaceId !== surfaceId) {
        problems.push({ path: `body.messages[${index}].${operation}.surfaceId`, code: "other_surface", value: String(body.surfaceId) });
        continue;
      }
      if (operation !== "createSurface" && operation !== "updateComponents") continue;
      for (const component of Array.isArray(body.components) ? body.components : []) {
        if (isRecord(component) && typeof component.id === "string") components.set(component.id, component as Component);
      }
    }
  });
  return components;
}

/**
 * Component ids in reading order, depth first from the root, as the renderer draws them.
 * `repeated` holds the ids under a child template: they are drawn once per row.
 */
function readingOrder(components: Map<string, Component>): { order: Map<string, number>; repeated: Set<string> } {
  const order = new Map<string, number>();
  const repeated = new Set<string>();
  const stack: Array<{ id: string; inRow: boolean }> = [{ id: "root", inRow: false }];
  while (stack.length > 0) {
    const { id, inRow } = stack.pop() as { id: string; inRow: boolean };
    const component = components.get(id);
    if (!component || order.has(id)) continue;
    order.set(id, order.size);
    if (inRow) repeated.add(id);
    const children: Array<{ id: string; inRow: boolean }> = [];
    const raw = component.children;
    if (Array.isArray(raw)) {
      for (const child of raw) if (typeof child === "string") children.push({ id: child, inRow });
    } else if (isRecord(raw) && typeof raw.componentId === "string") children.push({ id: raw.componentId, inRow: true });
    if (typeof component.child === "string") children.push({ id: component.child, inRow });
    stack.push(...children.reverse());
  }
  return { order, repeated };
}

function requireUnique(values: string[], path: string, problems: ReportProblem[]) {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) problems.push({ path, code: "duplicate", value });
    seen.add(value);
  }
}

const issueKinds = new Set(["conflict", "missing_context"]);

/**
 * Checks what the page relies on: the fields it shows, that every table-of-contents
 * entry points at a heading drawn once in this body with exactly the entry's text and in
 * reading order, and that no message belongs to another surface. Returns the problems;
 * an empty list means the file can be shown.
 *
 * `sources` may be empty (the Host named none, and none is invented), and `issues` lists
 * what a reader must check before trusting the report.
 */
export function checkReportDocument(value: unknown): ReportProblem[] {
  const problems: ReportProblem[] = [];
  const need = (ok: boolean, path: string) => { if (!ok) problems.push({ path, code: "missing" }); };
  if (!isRecord(value)) return [{ path: "$", code: "missing" }];
  if (value.format_version !== "0") {
    return [{ path: "format_version", code: "unsupported_version", value: String(value.format_version) }];
  }
  need(hasText(value.report_id), "report_id");
  need(hasText(value.title), "title");
  need(hasText(value.question), "question");

  const data = value.data;
  if (!isRecord(data)) problems.push({ path: "data", code: "missing" });
  else need(hasText(data.input_id), "data.input_id");

  if (value.sources !== undefined) {
    if (!Array.isArray(value.sources)) problems.push({ path: "sources", code: "missing" });
    else {
      value.sources.forEach((source, index) => need(
        isRecord(source) && hasText(source.id) && hasText(source.label) && typeof source.mock === "boolean",
        `sources[${index}]`,
      ));
      requireUnique(value.sources.filter(isRecord).map((source) => String(source.id)), "sources", problems);
    }
  }

  if (value.issues !== undefined) {
    if (!Array.isArray(value.issues)) problems.push({ path: "issues", code: "missing" });
    else {
      value.issues.forEach((issue, index) => need(
        isRecord(issue) && issueKinds.has(String(issue.kind)) && hasText(issue.message),
        `issues[${index}]`,
      ));
    }
  }

  const provenance = value.provenance;
  need(isRecord(provenance) && ["hand_authored", "offline_compile", "model"].includes(String(provenance.method)), "provenance.method");

  const body = value.body;
  if (!isRecord(body) || !hasText(body.surface_id) || !Array.isArray(body.messages) || body.messages.length === 0) {
    problems.push({ path: "body", code: "missing" });
    return problems;
  }
  const components = bodyComponents(body.messages, body.surface_id, problems);
  const { order, repeated } = readingOrder(components);
  if (!order.has("root")) problems.push({ path: "body", code: "missing", value: "root" });
  if (hasText(value.title)) {
    const title = value.title.trim();
    for (const component of components.values()) {
      if (typeof component.text === "string" && component.text.trim() === title) {
        problems.push({ path: `body.${component.id}`, code: "title_repeated" });
      }
    }
  }

  if (!Array.isArray(value.sections) || value.sections.length === 0) {
    problems.push({ path: "sections", code: "missing" });
    return problems;
  }
  const sections = value.sections;
  let previous = -1;
  sections.forEach((section, index) => {
    const path = `sections[${index}]`;
    if (!isRecord(section) || !hasText(section.id) || !hasText(section.title) || !isRecord(section.target)
      || !hasText(section.target.surface_id) || !hasText(section.target.component_id)) {
      problems.push({ path, code: "missing" });
      return;
    }
    const { surface_id: surfaceId, component_id: componentId } = section.target;
    if (surfaceId !== body.surface_id) {
      problems.push({ path: `${path}.target.surface_id`, code: "other_surface", value: surfaceId });
      return;
    }
    const component = components.get(componentId);
    const position = order.get(componentId);
    if (!component || position === undefined) {
      problems.push({ path: `${path}.target.component_id`, code: "target_missing", value: componentId });
      return;
    }
    if (component.role !== headingRole || typeof component.text !== "string") {
      problems.push({ path: `${path}.target.component_id`, code: "target_not_heading", value: componentId });
      return;
    }
    if (repeated.has(componentId)) {
      problems.push({ path: `${path}.target.component_id`, code: "target_repeated", value: componentId });
      return;
    }
    if (component.text !== section.title) {
      problems.push({ path: `${path}.title`, code: "target_text_differs", value: component.text });
    }
    if (position <= previous) problems.push({ path, code: "target_out_of_order" });
    previous = position;
  });
  const records = sections.filter(isRecord);
  requireUnique(records.map((section) => String(section.id)), "sections", problems);
  requireUnique(records.map((section) => isRecord(section.target) ? String(section.target.component_id) : ""), "sections", problems);
  return problems;
}

/**
 * The checks every report passes before the page shows it, saved or generated:
 * `checkReportDocument` and a body the renderer reads with every section target in it.
 * `path` names where the report came from.
 */
export function acceptReportDocument(
  parsed: unknown,
  readBody: ReadBody,
  path: string,
): Loaded<ReportDocument> {
  const problems = checkReportDocument(parsed);
  if (problems.length > 0) return { ok: false, failure: { kind: "invalid", path, problems } };
  const document = parsed as ReportDocument;
  let read: ReturnType<ReadBody> = null;
  try {
    read = readBody(document.body);
  } catch {
    read = null;
  }
  const state = read;
  if (!state || state.surfaceId !== document.body.surface_id
    || document.sections.some((section) => !Object.prototype.hasOwnProperty.call(state.components, section.target.component_id))) {
    return { ok: false, failure: { kind: "body_unreadable", path } };
  }
  return { ok: true, value: document };
}
