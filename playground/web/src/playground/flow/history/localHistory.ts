/*
 * Generation history, kept in this browser's localStorage: one list per page (Widget, Report),
 * newest first, at most HISTORY_LIMIT runs each. The page writes a run when it finishes; nothing
 * is sent anywhere. Storage that is full, disabled or holds something unreadable never breaks the
 * page: a full store drops its oldest runs to make room, and the rest answers with a failure the
 * page shows.
 */
import { isMaterialSource, type MaterialSource } from "../materialNote.ts";
import { jsonObjectMembers } from "../report/reportServiceGeneration.ts";
import { readHistoryUsage, type HistoryUsage } from "./historyUsage.ts";

export type HistoryKind = "widget" | "report";

/** One entry of the list: what the History tab shows. */
export type RunSummary = {
  id: string;
  product: HistoryKind;
  title: string;
  createdAt: string;
};

/** One saved run: the original request and the result, to rebuild the page. */
export type RunDetail = RunSummary & {
  model: string | null;
  engine: "live" | "offline";
  /** Null until the service reported it (a run saved before its usage was read). */
  usage: HistoryUsage | null;
  completedAt: string;
  request: Record<string, unknown>;
  artifact: Record<string, unknown>;
  /** Where a question sent alone got its material; null when the request carried its own. */
  materialSource: MaterialSource | null;
  /** The record as stored; its `request` member keeps the digits of integers past 2^53 - 1. */
  rawText: string;
};

/** What the page writes for a finished run. */
export type StoredRun = {
  run_id: string;
  product: HistoryKind;
  title: string;
  created_at: string;
  completed_at: string;
  model: string | null;
  engine: "live" | "offline";
  usage: HistoryUsage | null;
  request: Record<string, unknown>;
  artifact: Record<string, unknown>;
  material_source: MaterialSource | null;
};

/**
 * `unavailable`: this browser keeps no local storage for the page. `not_found`: the run is gone.
 * `failed`: anything else (storage full even for this run alone, a write that was refused).
 */
export type HistoryFailure = "unavailable" | "not_found" | "failed";
export type HistoryResult<T> = { ok: true; value: T } | { ok: false; failure: HistoryFailure };

export type HistoryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const HISTORY_LIMIT = 50;
export const PAGE_SIZE = 20;
export const historyKey = (product: HistoryKind) => `littlepress.playground.history.v1.${product}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The stored texts, newest first; null when storage cannot be read at all. */
function readTexts(storage: HistoryStorage, product: HistoryKind): string[] | null {
  let raw: string | null;
  try { raw = storage.getItem(historyKey(product)); } catch { return null; }
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    // Another shape (an older version, a hand edit) is treated as an empty history.
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function isQuotaError(error: unknown): boolean {
  return error instanceof DOMException
    && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED" || error.code === 22);
}

/** Writes the list; when storage is full, drops the oldest runs (never the first) until it fits. */
function writeTexts(storage: HistoryStorage, product: HistoryKind, texts: string[]): boolean {
  let kept = texts.slice(0, HISTORY_LIMIT);
  for (;;) {
    try {
      if (kept.length === 0) storage.removeItem(historyKey(product));
      else storage.setItem(historyKey(product), JSON.stringify(kept));
      return true;
    } catch (error) {
      if (!isQuotaError(error) || kept.length <= 1) return false;
      kept = kept.slice(0, -1);
    }
  }
}

function parseDetail(rawText: string): RunDetail | null {
  let value: unknown;
  try { value = JSON.parse(rawText); } catch { return null; }
  const summary = readSummary(value);
  if (!summary || !isRecord(value)) return null;
  if ((value.model !== null && typeof value.model !== "string") || (value.engine !== "live" && value.engine !== "offline")
    || typeof value.completed_at !== "string" || !isRecord(value.request) || !isRecord(value.artifact)) return null;
  return {
    ...summary, model: value.model, engine: value.engine, usage: readHistoryUsage(value.usage),
    completedAt: value.completed_at, request: value.request, artifact: value.artifact,
    materialSource: isMaterialSource(value.material_source) ? value.material_source : null, rawText,
  };
}

function readSummary(value: unknown): RunSummary | null {
  if (!isRecord(value)) return null;
  if (typeof value.run_id !== "string" || !value.run_id || (value.product !== "widget" && value.product !== "report")
    || typeof value.title !== "string" || typeof value.created_at !== "string" || !Number.isFinite(Date.parse(value.created_at))) return null;
  return { id: value.run_id, product: value.product, title: value.title, createdAt: value.created_at };
}

function summaryOf(text: string): RunSummary | null {
  try { return readSummary(JSON.parse(text)); } catch { return null; }
}

/**
 * The record as JSON text. `requestText` is the request exactly as it was sent, so a pasted
 * integer past 2^53 - 1 keeps its digits; it is used only when it is a JSON object.
 */
export function storedRunText(run: StoredRun, requestText?: string): string {
  const { request, ...rest } = run;
  let sent = JSON.stringify(request);
  if (requestText !== undefined) {
    try { if (isRecord(JSON.parse(requestText))) sent = requestText; } catch { /* Keep the parsed request. */ }
  }
  return `${JSON.stringify(rest).slice(0, -1)},"request":${sent}}`;
}

/** Newest first. `next` is the ID to pass back as `before` for the next page. */
export function listRuns(
  storage: HistoryStorage | null,
  query: { product: HistoryKind; q?: string; before?: string | null; limit?: number },
): HistoryResult<{ items: RunSummary[]; next: string | null }> {
  if (!storage) return { ok: false, failure: "unavailable" };
  const texts = readTexts(storage, query.product);
  if (texts === null) return { ok: false, failure: "failed" };
  const search = query.q?.trim().toLocaleLowerCase() ?? "";
  // A malformed entry is left out rather than hiding the rest of the history.
  const matching = texts.flatMap((text) => {
    const summary = summaryOf(text);
    return summary && summary.product === query.product && (!search || summary.title.toLocaleLowerCase().includes(search)) ? [summary] : [];
  });
  const start = query.before ? matching.findIndex((item) => item.id === query.before) + 1 : 0;
  const limit = query.limit ?? PAGE_SIZE;
  const items = matching.slice(start, start + limit);
  const next = start + limit < matching.length && items.length ? items[items.length - 1]!.id : null;
  return { ok: true, value: { items, next } };
}

export function readRun(storage: HistoryStorage | null, product: HistoryKind, runId: string): HistoryResult<RunDetail> {
  if (!storage) return { ok: false, failure: "unavailable" };
  const texts = readTexts(storage, product);
  if (texts === null) return { ok: false, failure: "failed" };
  const text = texts.find((item) => summaryOf(item)?.id === runId);
  if (text === undefined) return { ok: false, failure: "not_found" };
  const detail = parseDetail(text);
  return detail && detail.product === product ? { ok: true, value: detail } : { ok: false, failure: "failed" };
}

/** Saves a finished run first in its page's list, replacing an older copy of the same run. */
export function saveRun(storage: HistoryStorage | null, run: StoredRun, requestText?: string): HistoryResult<void> {
  if (!storage) return { ok: false, failure: "unavailable" };
  const texts = readTexts(storage, run.product);
  if (texts === null) return { ok: false, failure: "failed" };
  const others = texts.filter((text) => summaryOf(text)?.id !== run.run_id);
  return writeTexts(storage, run.product, [storedRunText(run, requestText), ...others])
    ? { ok: true, value: undefined } : { ok: false, failure: "failed" };
}

/** Adds the usage the service reported after the run was saved; a run that is gone stays gone. */
export function saveRunUsage(storage: HistoryStorage | null, product: HistoryKind, runId: string, usage: HistoryUsage): void {
  if (!storage) return;
  const texts = readTexts(storage, product);
  if (!texts) return;
  const index = texts.findIndex((text) => summaryOf(text)?.id === runId);
  if (index < 0) return;
  const detail = parseDetail(texts[index]!);
  if (!detail || detail.usage) return;
  // The stored request text stays as it is; only the usage member changes.
  const requestText = jsonObjectMembers(detail.rawText).find(({ key }) => key === "request")?.value;
  const next = [...texts];
  next[index] = storedRunText({
    run_id: detail.id, product: detail.product, title: detail.title, created_at: detail.createdAt,
    completed_at: detail.completedAt, model: detail.model, engine: detail.engine, usage,
    request: detail.request, artifact: detail.artifact, material_source: detail.materialSource,
  }, requestText);
  writeTexts(storage, product, next);
}

/** Deletes one run. A run that is already gone counts as deleted. */
export function deleteRun(storage: HistoryStorage | null, product: HistoryKind, runId: string): HistoryResult<void> {
  if (!storage) return { ok: false, failure: "unavailable" };
  const texts = readTexts(storage, product);
  if (texts === null) return { ok: false, failure: "failed" };
  return writeTexts(storage, product, texts.filter((text) => summaryOf(text)?.id !== runId))
    ? { ok: true, value: undefined } : { ok: false, failure: "failed" };
}

/** Deletes every run of one page, not only the ones a search shows. */
export function clearRuns(storage: HistoryStorage | null, product: HistoryKind): HistoryResult<void> {
  if (!storage) return { ok: false, failure: "unavailable" };
  try { storage.removeItem(historyKey(product)); } catch { return { ok: false, failure: "failed" }; }
  return { ok: true, value: undefined };
}

/** The page's localStorage, or null where the browser refuses it. */
export function pageStorage(): HistoryStorage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}
