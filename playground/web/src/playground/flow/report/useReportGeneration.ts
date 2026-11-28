import { readA2uiSurfaceState, type A2uiSurfaceState } from "@littlepress/renderer-web";
import type { ProviderEntry } from "@littlepress/playground-contracts/contracts";
import type { ReportDocument } from "@littlepress/playground-contracts/report-document";
import { useCallback, useEffect, useRef, useState } from "react";
import { useUiText } from "../../../shared/useInterfaceLanguage";
import { useRunHistory } from "../history/useRunHistory";
import { decodeReportRun, encodeReportRun } from "../history/historyResults";
import type { HistoryUsage } from "../history/historyUsage";
import { apiBaseUrl } from "../../playgroundApi";
import { useReloadOnKeyChange } from "../../../shared/apiKeys";
import type { GenerateFailure, RunSummary } from "./reportRunDisplay.ts";
import type { RequestProblem } from "./reportRequest.ts";
import { serviceFailureHasDetailCode, serviceFailureText, serviceRequestId } from "../serviceStream.ts";
import {
  serviceReportRequest,
  serviceReportRequestJson,
  streamServiceReport,
} from "./reportServiceGeneration.ts";
import {
  loadServiceModels,
  serviceModelChoiceValid,
  serviceRunIdentity,
  ServiceModelsError,
  serviceModelsPath,
  type ServiceModelChoice,
  type ServiceModelsFailure,
  type ServiceModelsState,
  type ServiceRunIdentity,
} from "../serviceModels.ts";
/** Anything thrown while reading the catalog becomes the reason the picker can explain. */
function serviceModelsFailure(reason: unknown): ServiceModelsFailure {
  if (reason instanceof ServiceModelsError) return reason.failure;
  return { reason: "unreachable", endpoint: serviceModelsPath };
}


/**
 * What the one input box holds: a question (empty means "run the open preset again"), or a
 * pasted `ReportRequest`.
 */
export type InputMode = "question" | "paste";
const RETIRED_REPORT_GENERATION_MODE_KEY = "littlepress.playground.report-generation-mode";

/** The open preset's input, as Generate sends it. */
export type PresetInput = { id: string; title: string; question: string; request: Record<string, unknown> };

/**
 * Where the request a run sends came from: the open preset; a question sent directly to the
 * formal service or the paste box, with the `text` as written; or a saved history record, whose
 * `sentText` is the request as Cloud kept it.
 */
export type RequestSource =
  ({ sentText?: string } & (
    | { kind: "preset"; id: string; title: string }
    | { kind: "question"; question: string }
    | { kind: "pasted"; text: string }
    | { kind: "history" }
  ));

/**
 * A request as JSON text, for the request panel and Edit a copy. A pasted one is the text as
 * written, which is also what was sent (see streamReport): JSON.parse reads an integer past
 * 2^53 - 1 as the nearest double, so writing the parsed value out again would change its
 * digits. Any other request is written out from its value.
 */
export function requestText(request: Record<string, unknown>, source: RequestSource): string {
  return source.sentText ?? (source.kind === "pasted" ? source.text : JSON.stringify(request, null, 2));
}

/** A checked result: generated on this page, or rebuilt from a saved history record. */
export type GeneratedReport = {
  key: string;
  document: ReportDocument;
  /** The chat answer from the checked result. */
  answer: string | null;
  surface: A2uiSurfaceState;
  /** Step 2: writing and checking the report. */
  run: RunSummary | null;
  model: ProviderEntry | null;
  /** The `ReportRequest` the report was written from, and where it came from. */
  request: Record<string, unknown>;
  source: RequestSource;
  /** Formal-service correlation IDs, kept for diagnostics and the later usage lookup. */
  serviceRequestId: string | null;
  serviceRunId: string | null;
  /** Formal engine and the model the run started with (the deployment default when none was chosen). */
  serviceIdentity: ServiceRunIdentity | null;
  finishedAt: Date;
  /**
   * Milliseconds from the browser's request to the final event, for a report generated on this
   * page; null for one reopened from history, whose record keeps no timing. The service sends no
   * split between finding the material and writing the report, so this is the only time there is.
   */
  observedMs: number | null;
  /** Usage saved with a history record; a report generated on this page reads it from the service. */
  usage?: HistoryUsage;
};

/**
 * `input`: reading the request; `service`: the selected service writes and checks the report.
 */
export type RunStep = "input" | "service";

/** How far the model got: the sections finished so far. How many will follow is not known. */
export type RunProgress = { sections: number };

/**
 * The sections of the running report finished so far. It is shown in place of the report
 * on screen, marked as unfinished, and is never kept: the checked report replaces it, and
 * a failure or cancel drops it. `key` is the key the finished report will have, so the
 * page swaps one for the other without moving what is already on screen. `picks` is the
 * reader's pick count when the run started; once the reader opens another report, the
 * draft is no longer shown.
 */
export type DraftReport = {
  key: string;
  document: ReportDocument;
  /** The chat answer read from the draft's first section; provisional until the result. */
  answer: string | null;
  surface: A2uiSurfaceState;
  progress: RunProgress;
  picks: number;
  request: Record<string, unknown>;
  source: RequestSource;
};

export type RunState =
  | { status: "idle" }
  | { status: "running"; step: RunStep; model: ProviderEntry | null; startedAt: number; progress: RunProgress | null; serviceIdentity?: ServiceRunIdentity | null }
  | { status: "failed"; failure: GenerateFailure; model: ProviderEntry | null; progress: RunProgress | null; serviceIdentity?: ServiceRunIdentity | null }
  /** `mayBill`: a paid model had already been asked, so the call may still finish upstream. */
  | { status: "cancelled"; mayBill: boolean; progress: RunProgress | null; serviceIdentity?: ServiceRunIdentity | null }
  /** The input changed while a run was pending; its result is dropped. */
  | { status: "dropped" }
  /** `shown` is false when the reader picked another report while this one was being made. */
  | { status: "done"; key: string; shown: boolean };

type Options = {
  /** The preset that is open, or null when none is (the page opens with none, or the list failed). */
  preset: PresetInput | null;
  /** False until the preset list has been read (or failed), so an empty box is not yet a new request. */
  listSettled: boolean;
  /** The language a report written from a typed question uses; follows the interface. */
  locale: string;
  /**
   * Counts the reader's own picks of a report to read. Compared before and after a run, so
   * a finished run does not replace a report the reader chose meanwhile. The first preset
   * opening on its own does not count.
   */
  readerPicks: number;
  show: (report: GeneratedReport) => void;
};

/**
 * Owns the Report page's formal generation tools: the input box, one run at a time, and the
 * signed-in user's saved reports. Nothing runs until the reader asks.
 *
 * Every run gets a sequence number. Cancelling or changing the input mode moves the number
 * on and aborts the request, so a late answer for an earlier input is dropped.
 *
 * A run streams: each partial the service sends becomes the draft, replacing the one before
   * it whole, and the checked report replaces it at the end. A run that fails, is cancelled
   * or is dropped drops its draft, so the last complete report is the readable one again.
 */
export function useReportGeneration({ preset, listSettled, locale, readerPicks, show }: Options) {
  const t = useUiText();
  const [mode, setModeState] = useState<InputMode>("question");
  const [questionText, setQuestionText] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [pasteProblems, setPasteProblems] = useState<RequestProblem[]>([]);
  const [serviceModels, setServiceModels] = useState<ServiceModelsState>({ kind: "idle" });
  const [serviceModelId, setServiceModelId] = useState<ServiceModelChoice>(null);
  const [diagnosticRunId, setDiagnosticRunId] = useState<string | null>(null);
  const serviceModelsAbort = useRef<AbortController | null>(null);
  const [run, setRunState] = useState<RunState>({ status: "idle" });
  const runRef = useRef<RunState>(run);
  const setRun = useCallback((next: RunState) => {
    runRef.current = next;
    setRunState(next);
  }, []);
  const history = useRunHistory("report", decodeReportRun, encodeReportRun);
  const saveHistory = history.save;
  const [draft, setDraft] = useState<DraftReport | null>(null);
  const sequence = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const picksRef = useRef(readerPicks);
  picksRef.current = readerPicks;

  // Blank as the service decides it, since a typed question is sent as the question.
  const question = questionText.trim();
  /** An empty box with a preset open means: run this preset again. */
  const rerunsPreset = mode === "question" && question === "" && preset !== null;
  /** An empty box with no preset open has nothing to send; Generate is off until a question is typed. */
  const needsQuestion = mode === "question" && question === "" && preset === null;
  /** An empty box before the preset list is read has nothing to run yet: no preset, no question. */
  const waitingForPresets = mode === "question" && question === "" && !listSettled;
  useEffect(() => () => {
    sequence.current += 1;
    inFlight.current?.abort();
    serviceModelsAbort.current?.abort();
  }, []);

  useEffect(() => {
    try { localStorage.removeItem(RETIRED_REPORT_GENERATION_MODE_KEY); } catch { /* Storage may be disabled. */ }
  }, []);

  const stop = () => {
    sequence.current += 1;
    inFlight.current?.abort();
    inFlight.current = null;
    setDraft(null);
  };

  /**
   * `keepRun` is for New report: like opening another report it lets a run go on, and the report
   * goes to History. Any other change of input drops the run that belonged to the old input.
   */
  const setMode = useCallback((next: InputMode, { keepRun = false }: { keepRun?: boolean } = {}) => {
    setModeState(next);
    setPasteProblems([]);
    if (runRef.current.status === "running") {
      if (keepRun) return;
      stop();
      setRun({ status: "dropped" });
    } else if (runRef.current.status === "failed") {
      // A failure belonged to the previous input.
      setRun({ status: "idle" });
    }
  }, [setRun]);

  /**
   * An empty question box: for New report, and when the reader opens another preset. A preset
   * opened from the address keeps a question typed while the list was read.
   */
  const resetQuestion = useCallback(() => {
    setQuestionText("");
  }, []);

  /** Edit a copy: puts a request in the paste box, as `requestText` writes it. */
  const editCopy = useCallback((request: Record<string, unknown>, source: RequestSource) => {
    setPasteText(requestText(request, source));
    if (mode === "paste") return;
    setMode("paste");
  }, [mode, setMode]);

  const loadModelsForService = useCallback(() => {
    serviceModelsAbort.current?.abort();
    const controller = new AbortController();
    serviceModelsAbort.current = controller;
    setServiceModels({ kind: "loading" });
    void loadServiceModels((path, init) => window.fetch(`${apiBaseUrl}${path}`, init), controller.signal)
      .then((catalog) => {
        if (!controller.signal.aborted && serviceModelsAbort.current === controller) setServiceModels(catalog);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted && serviceModelsAbort.current === controller) {
          setServiceModels({ kind: "error", failure: serviceModelsFailure(reason) });
        }
      });
  }, []);

  useEffect(() => {
    if (serviceModels.kind === "idle") loadModelsForService();
  }, [loadModelsForService, serviceModels.kind]);
  useReloadOnKeyChange(loadModelsForService);

  const cancel = useCallback(() => {
    const state = runRef.current;
    if (state.status !== "running") return;
    stop();
    setRun({ status: "cancelled", mayBill: state.step !== "input" && state.serviceIdentity?.engine !== "offline", progress: state.progress, serviceIdentity: state.serviceIdentity });
  }, [setRun]);

  const generate = useCallback(async (): Promise<"started" | "invalid_paste" | "empty_question" | "busy"> => {
    if (runRef.current.status === "running" || waitingForPresets) return "busy";
    const model: ProviderEntry | null = null;
    if (
      serviceModels.kind !== "ready"
      || (serviceModels.engine === "live" && (
        serviceModels.models.length === 0
        || !serviceModelChoiceValid(serviceModels, serviceModelId)
        || (serviceModelId === null && serviceModels.defaults.report === null)
      ))
    ) return "busy";
    setDiagnosticRunId(null);
    const selectedServiceModel = serviceModels.engine === "live"
      ? serviceModelId
      : null;
    const runServiceIdentity = serviceRunIdentity(serviceModels, selectedServiceModel, "report");

    // A pasted request is checked here, before a run starts, so nothing is sent.
    let pasted: Record<string, unknown> | null = null;
    // The text as written: what a pasted request is sent, shown and copied as (see requestText).
    const pastedText = pasteText;
    if (mode === "paste") {
      try {
        const parsed: unknown = JSON.parse(pastedText);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("object");
        pasted = parsed as Record<string, unknown>;
      } catch {
        const problems: RequestProblem[] = [{ path: "$", code: "not_json" }];
        setPasteProblems(problems);
        setRun({ status: "failed", failure: { kind: "input_invalid", problems, pasted: true }, model, progress: null });
        return "invalid_paste";
      }
    }
    setPasteProblems([]);
    if (mode === "question" && !question && !preset) {
      setRun({ status: "failed", failure: { kind: "question_empty" }, model, progress: null });
      return "empty_question";
    }

    stop();
    const id = sequence.current;
    const controller = new AbortController();
    inFlight.current = controller;
    const startedWith = picksRef.current;
    const current = () => id === sequence.current;
    const startedAt = Date.now();
    const observedStarted = performance.now();
    setRun({ status: "running", step: "input", model, startedAt, progress: null, serviceIdentity: runServiceIdentity });
    let progress: RunProgress | null = null;

    try {
      let request: unknown = pasted;
      let source: RequestSource = { kind: "pasted", text: pastedText };
      if (mode === "question" && !question && preset) {
        request = preset.request;
        source = { kind: "preset", id: preset.id, title: preset.title };
      }
      if (mode === "question" && question) {
        request = { question, locale };
        source = { kind: "question", question };
      }

      setRun({ status: "running", step: "service", model, startedAt, progress: null, serviceIdentity: runServiceIdentity });
      const key = serviceRequestId("report");
      const sent = request as Record<string, unknown>;
      let displayedRequest = sent;
      let displayedSource = source;
      const formalRequestId = key;
      const sentText = source.kind === "pasted"
        ? serviceReportRequestJson(source.text, formalRequestId, selectedServiceModel)
        : JSON.stringify(serviceReportRequest(sent, formalRequestId, selectedServiceModel));
      displayedRequest = JSON.parse(sentText) as Record<string, unknown>;
      displayedSource = { ...source, sentText };
      const read: { surface: A2uiSurfaceState | null } = { surface: null };
      const readBody = (body: unknown) => {
        read.surface = readA2uiSurfaceState(body);
        return read.surface;
      };
      const onPartial = (partial: { document: ReportDocument; answer: string | null; sections: number }) => {
          if (!current() || !read.surface) return;
          progress = { sections: partial.sections };
          setDraft({ key, document: partial.document, answer: partial.answer, surface: read.surface, progress, picks: startedWith, request: displayedRequest, source: displayedSource });
          setRun({ status: "running", step: "service", model, startedAt, progress, serviceIdentity: runServiceIdentity });
      };
      const result = await streamServiceReport(
        apiBaseUrl,
        {
          request: sent,
          ...(source.kind === "pasted" ? { rawRequest: source.text } : {}),
          requestId: formalRequestId,
          model: selectedServiceModel,
          sentText: displayedSource.sentText,
        },
        window.fetch.bind(window),
        readBody,
        onPartial,
        controller.signal,
        (event) => {
          if (current() && event.run_id) setDiagnosticRunId(event.run_id);
        },
      );
      if (!current()) return "started";
      setDraft(null);
      if (result.kind === "failed" || !read.surface) {
        let failure: GenerateFailure;
        if (result.kind === "report") {
          failure = { kind: "unexpected", message: "The generation service returned an unreadable report." };
        } else {
          const serviceFailure = result.failure;
          if (serviceFailure.kind !== "response_invalid" && serviceFailureHasDetailCode(serviceFailure, "unknown_model")) loadModelsForService();
          failure = {
            kind: "unexpected",
            message: serviceFailure.kind === "response_invalid"
              ? "The generation service returned an invalid report."
              : serviceFailureText(serviceFailure, t),
          };
        }
        setRun({
          status: "failed",
          failure,
          model,
          progress,
          serviceIdentity: runServiceIdentity,
        });
        return "started";
      }
      const report: GeneratedReport = {
        key,
        document: result.document,
        answer: result.answer,
        surface: read.surface,
        run: null,
        model,
        request: displayedRequest,
        source: displayedSource,
        serviceRequestId: result.requestId,
        serviceRunId: result.runId,
        serviceIdentity: runServiceIdentity,
        finishedAt: new Date(),
        observedMs: Math.round(performance.now() - observedStarted),
      };
      // Saved in this browser's history; the list shows it at once.
      void saveHistory(result.runId, report);
      const unchanged = picksRef.current === startedWith;
      if (unchanged) show(report);
      setRun({ status: "done", key: report.key, shown: unchanged });
    } catch (error) {
      // An aborted request rejects after cancel or an input change, which already set the
      // state. Anything else is a fault on this page; say so instead of spinning forever.
      if (!controller.signal.aborted && current()) {
        setDraft(null);
        setRun({ status: "failed", failure: { kind: "unexpected", message: error instanceof Error ? error.message : String(error) }, model, progress, serviceIdentity: runServiceIdentity });
      }
      return "started";
    } finally {
      if (current()) inFlight.current = null;
    }
    return "started";
  }, [loadModelsForService, locale, mode, pasteText, preset, question, serviceModelId, serviceModels, setRun, show, waitingForPresets, saveHistory, t]);

  /** Closes the notice of a run that failed. */
  const dismissNotice = useCallback(() => {
    if (runRef.current.status === "failed") setRun({ status: "idle" });
  }, [setRun]);

  return {
    preset,
    mode,
    setMode,
    questionText,
    setQuestionText,
    resetQuestion,
    editCopy,
    rerunsPreset,
    needsQuestion,
    waitingForPresets,
    pasteText,
    setPasteText,
    pasteProblems,
    serviceModels,
    serviceModelId,
    diagnosticRunId,
    setServiceModelId,
    loadModelsForService,
    canRunService: serviceModels.kind === "ready" && (
      serviceModels.engine === "offline"
      || (serviceModels.models.length > 0
        && serviceModelChoiceValid(serviceModels, serviceModelId)
        && (serviceModelId !== null || serviceModels.defaults.report !== null))
    ),
    run,
    generate,
    cancel,
    dismissNotice,
    history,
    draft,
  };
}
