import { readA2uiSurfaceState, type A2uiSurfaceState } from "@littlepress/renderer-web";
import type { ReportDocument } from "@littlepress/playground-contracts/report-document";
import { useCallback, useEffect, useRef, useState } from "react";
import { readRunSummary, type RunSummary } from "./reportRunDisplay.ts";
import { acceptReportDocument, type Loaded, type ReportLoadFailure } from "./reportLoader.ts";
import {
  loadReportPresetCatalog,
  reportPresetCatalogPath,
  type ReportPresetCatalog,
  type ReportPresetEntry,
  type ReportPresetScenario,
} from "./reportPresetCatalog.ts";

/** An opened preset: its input, its saved entry, the checked document, its chat answer and the run it came from. */
export type OpenPreset = {
  scenario: ReportPresetScenario;
  entry: ReportPresetEntry;
  document: ReportDocument;
  answer: string;
  surface: A2uiSurfaceState;
  run: RunSummary | null;
};

const catalogRequests = new Map<string, Promise<Loaded<ReportPresetCatalog>>>();

/**
 * One catalog request shared across mounts during this browser session, like the Widget
 * preset catalog. A failed read is forgotten, so Try again fetches the file again.
 */
function sharedCatalog(base: string, language: "en" | "zh"): Promise<Loaded<ReportPresetCatalog>> {
  const key = `${base}:${language}`;
  const existing = catalogRequests.get(key);
  if (existing) return existing;
  const request = loadReportPresetCatalog(base, window.fetch.bind(window), undefined, language).then(
    (result) => {
      if (!result.ok) catalogRequests.delete(key);
      return result;
    },
    (error: unknown) => {
      catalogRequests.delete(key);
      throw error;
    },
  );
  catalogRequests.set(key, request);
  return request;
}

type CatalogState =
  | { status: "loading" }
  | { status: "ready"; catalog: ReportPresetCatalog }
  | { status: "failed"; failure: ReportLoadFailure };

const reportParam = "report";

function requestedPresetId(): string | null {
  return new URLSearchParams(window.location.search).get(reportParam);
}

function rememberPresetId(id: string | null) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(reportParam, id);
  else url.searchParams.delete(reportParam);
  url.hash = "";
  window.history.replaceState(window.history.state, "", url);
}

/** Checks a preset's saved result the way a generated report is checked. */
export function openPreset(catalog: ReportPresetCatalog, id: string): { ok: true; value: OpenPreset } | { ok: false; failure: ReportLoadFailure } {
  const scenario = catalog.scenarios.find((candidate) => candidate.id === id);
  if (!scenario) return { ok: false, failure: { kind: "unknown_sample", id } };
  const entry = catalog.entries.find((candidate) => candidate.scenarioId === id);
  if (!entry) return { ok: false, failure: { kind: "no_result", id } };
  const read: { surface: A2uiSurfaceState | null } = { surface: null };
  const readBody = (body: unknown) => {
    read.surface = readA2uiSurfaceState(body);
    return read.surface;
  };
  const accepted = acceptReportDocument(entry.result.document, readBody, `${reportPresetCatalogPath} (${id})`);
  if (!accepted.ok) return accepted;
  if (!read.surface) return { ok: false, failure: { kind: "body_unreadable", path: `${reportPresetCatalogPath} (${id})` } };
  return {
    ok: true,
    value: {
      scenario,
      entry,
      document: accepted.value,
      answer: entry.result.answer,
      surface: read.surface,
      run: "run" in entry.result ? readRunSummary(entry.result.run) : null,
    },
  };
}

/**
 * Owns the preset list and the open preset. The only file read is the static catalog
 * under `public/presets/report/`; opening a preset shows its saved result from memory, so
 * nothing here calls the Playground service or a model.
 *
 * No preset is open until the reader picks one, unless the address names one (`?report=`).
 * The last preset that opened stays on screen when another one fails its checks.
 */
export function useReportPresets(language: "en" | "zh" = "en") {
  const [state, setState] = useState<CatalogState>({ status: "loading" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [current, setCurrent] = useState<OpenPreset | null>(null);
  const [failure, setFailure] = useState<ReportLoadFailure | null>(null);
  const base = import.meta.env.BASE_URL;

  const open = useCallback((catalog: ReportPresetCatalog, id: string) => {
    setSelectedId(id);
    const opened = openPreset(catalog, id);
    if (opened.ok) {
      setCurrent(opened.value);
      setFailure(null);
    } else {
      setFailure(opened.failure);
    }
  }, []);

  const loadCatalog = useCallback(async (signal: AbortSignal) => {
    setState({ status: "loading" });
    setCurrent(null);
    let result: Loaded<ReportPresetCatalog>;
    try {
      result = await sharedCatalog(base, language);
    } catch {
      result = { ok: false, failure: { kind: "list_unreachable", status: null } };
    }
    if (signal.aborted) return;
    if (!result.ok) {
      setState({ status: "failed", failure: result.failure });
      return;
    }
    setState({ status: "ready", catalog: result.value });
    const wanted = requestedPresetId();
    if (wanted) open(result.value, wanted);
  }, [base, language, open]);

  const catalogAbort = useRef<AbortController | null>(null);
  const reloadCatalog = useCallback(() => {
    catalogAbort.current?.abort();
    const controller = new AbortController();
    catalogAbort.current = controller;
    void loadCatalog(controller.signal);
  }, [loadCatalog]);

  useEffect(() => {
    reloadCatalog();
    return () => catalogAbort.current?.abort();
  }, [reloadCatalog]);

  const select = useCallback((id: string) => {
    if (state.status !== "ready") return;
    rememberPresetId(id);
    open(state.catalog, id);
  }, [open, state]);

  /** Closes the open preset, and a preset that failed to open: nothing is selected. */
  const clear = useCallback(() => {
    rememberPresetId(null);
    setSelectedId(null);
    setCurrent(null);
    setFailure(null);
  }, []);

  /** Reads the catalog again after it failed to load. */
  const retry = useCallback(() => {
    if (state.status === "failed") reloadCatalog();
  }, [reloadCatalog, state.status]);

  const selectedScenario = state.status === "ready" && selectedId
    ? state.catalog.scenarios.find((scenario) => scenario.id === selectedId) ?? null
    : null;

  // The address names a preset that opens once the list is read.
  const opening = state.status === "loading" && requestedPresetId() !== null;

  return { state, selectedId, selectedScenario, current, failure, opening, select, clear, retry };
}
