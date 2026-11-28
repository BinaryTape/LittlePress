/**
 * Reads the Report preset catalog, `public/presets/report/catalog.json`, written by
 * `service/scripts/bake_report_presets.py`. Each preset is an input (a `ReportRequest`)
 * and one saved result for it, so opening a preset needs no request to the service.
 *
 * The header and every field the page uses are checked here; a saved document is checked
 * by `acceptReportDocument` when its preset is opened, like a generated one.
 *
 * Values are imported only from this folder, so Node can run the tests directly.
 */
import type { Loaded, ReportFetch } from "./reportLoader.ts";
import { inPresetOrder, reportPresetOrder } from "../../presetOrder.ts";

export const reportPresetCatalogPath = "presets/report/catalog.json";
export function reportPresetPath(language: "en" | "zh") {
  return language === "zh" ? "presets/report/catalog.zh.json" : reportPresetCatalogPath;
}

/** The groups the bake script writes presets in. The page lists them in `reportPresetOrder`. */
export const reportPresetGroups = ["reference", "portfolio", "engineering", "fpa", "permits", "field-ops"] as const;
export type ReportPresetGroup = (typeof reportPresetGroups)[number];

/** How the saved result was written. */
export type ReportPresetProvenance = "model" | "offline" | "hand_authored";

export type ReportPresetScenario = {
  id: string;
  title: string;
  group: ReportPresetGroup;
  origin: "benchmark" | "hand_authored";
  question: string;
  /** The `ReportRequest` Generate sends. `reportRequest.ts` checks it before sending. */
  request: Record<string, unknown>;
};

export type ReportPresetEntry = {
  id: string;
  scenarioId: string;
  title: string;
  createdAt: string;
  provenance: ReportPresetProvenance;
  providerId: string | null;
  model: string | null;
  promptVersion: string | null;
  promptSha256: string | null;
  /** The benchmark run the result was imported from, when there is one. */
  benchmarkRun: string | null;
  requestSha256: string;
  costUsd: number | null;
  timing: { totalMs: number | null; observedTotalMs: number | null };
  /** Existing imported/debug results keep their internal run record. New SDK-baked results
   * keep only the formal API correlation ids; the API does not expose raw model traces. */
  result:
    | { document: unknown; answer: string; run: unknown }
    | { document: unknown; answer: string; request_id: string; run_id: string };
};

export type ReportPresetCatalog = {
  version: 1;
  providerId: string;
  model: string;
  mock: true;
  generatedAt: string;
  scenarios: ReportPresetScenario[];
  entries: ReportPresetEntry[];
};

const provenances = new Set<string>(["model", "offline", "hand_authored"]);
const groups = new Set<string>(reportPresetGroups);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const textOrNull = (value: unknown) => value === null || typeof value === "string";
const numberOrNull = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value));

function isScenario(value: unknown): value is ReportPresetScenario {
  return isRecord(value) && isText(value.id) && isText(value.title) && groups.has(String(value.group))
    && (value.origin === "benchmark" || value.origin === "hand_authored") && isText(value.question)
    && isRecord(value.request);
}

function isEntry(value: unknown): value is ReportPresetEntry {
  if (!isRecord(value) || !isText(value.id) || !isText(value.scenarioId) || !isText(value.title)
    || typeof value.createdAt !== "string" || !provenances.has(String(value.provenance))) return false;
  if (![value.providerId, value.model, value.promptVersion, value.promptSha256, value.benchmarkRun].every(textOrNull)) return false;
  if (!numberOrNull(value.costUsd) || !isRecord(value.timing) || !numberOrNull(value.timing.totalMs)
    || !numberOrNull(value.timing.observedTotalMs)) return false;
  const result = value.result;
  if (!isRecord(result) || !("document" in result) || !isText(result.answer)) return false;
  if (value.provenance === "hand_authored") return "run" in result && result.run === null;
  if ("run" in result) return isRecord(result.run);
  return Object.keys(result).length === 4 && isText(result.request_id) && isText(result.run_id);
}

/**
 * Returns the catalog when its header, presets and entries have the fields the page uses,
 * each preset id is used once and each entry belongs to exactly one preset; null otherwise.
 */
export function parseReportPresetCatalog(value: unknown): ReportPresetCatalog | null {
  if (!isRecord(value) || value.version !== 1 || value.mock !== true || typeof value.providerId !== "string"
    || typeof value.model !== "string" || typeof value.generatedAt !== "string"
    || !Array.isArray(value.scenarios) || !Array.isArray(value.entries)) return null;
  const ids = new Set<string>();
  for (const scenario of value.scenarios) {
    if (!isScenario(scenario) || ids.has(scenario.id)) return null;
    ids.add(scenario.id);
  }
  const used = new Set<string>();
  for (const entry of value.entries) {
    if (!isEntry(entry) || !ids.has(entry.scenarioId) || used.has(entry.scenarioId)) return null;
    used.add(entry.scenarioId);
  }
  return value as ReportPresetCatalog;
}

/** The presets in page order: the Playground's display order (`presetOrder.ts`). */
export function orderReportPresets(scenarios: ReportPresetScenario[]): ReportPresetScenario[] {
  return inPresetOrder(scenarios, reportPresetOrder, (scenario) => scenario.id);
}

/**
 * The presets whose title, question or id contain every word of the search, ignoring case;
 * all presets for an empty search. Order is kept, so the list and the switcher still
 * follow the page order.
 */
export function filterReportPresets(scenarios: ReportPresetScenario[], query: string): ReportPresetScenario[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return scenarios;
  return scenarios.filter((scenario) => {
    const text = `${scenario.title} ${scenario.question} ${scenario.id}`.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Reads the catalog. An aborted request rejects; every other failure is returned. */
export async function loadReportPresetCatalog(
  baseUrl: string,
  fetcher: ReportFetch,
  signal?: AbortSignal,
  language: "en" | "zh" = "en",
): Promise<Loaded<ReportPresetCatalog>> {
  let response: Response;
  try {
    response = await fetcher(`${baseUrl}${reportPresetPath(language)}`, { signal, cache: "no-cache" });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, failure: { kind: "list_unreachable", status: null } };
  }
  if (!response.ok) return { ok: false, failure: { kind: "list_unreachable", status: response.status } };
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, failure: { kind: "list_invalid" } };
  }
  const catalog = parseReportPresetCatalog(parsed);
  return catalog ? { ok: true, value: catalog } : { ok: false, failure: { kind: "list_invalid" } };
}
