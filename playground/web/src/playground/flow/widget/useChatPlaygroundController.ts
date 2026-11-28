import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readA2uiSurfaceState, type A2uiMessage } from "@littlepress/renderer-web";
import type { A2uiInputChange, ActionOutcome, ActionInvocation, A2uiActionHandler } from "@littlepress/renderer-web/react";
import type { GenerateRequest, SurfaceArtifact } from "@littlepress/ui-foundation-contracts/contracts";
import { validateHostActionPayload } from "@littlepress/ui-foundation-contracts/validation";
import { useUiText } from "../../../shared/useInterfaceLanguage";
import { artifactData, followUpInstructions, followUpPick, withFollowUpAction, type FollowUpTurn } from "./followUp.ts";
import { useRunHistory } from "../history/useRunHistory";
import { useLibraryTab } from "../history/useLibraryTab";
import { decodeWidgetRun, encodeWidgetRun } from "../history/historyResults";
import type { HistoryUsage } from "../history/historyUsage";
import { apiBaseUrl } from "../../playgroundApi";
import { useReloadOnKeyChange } from "../../../shared/apiKeys";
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
import { serviceFailureHasDetailCode, serviceFailureText } from "../serviceStream.ts";
import { isMaterialSource, type MaterialSource } from "../materialNote.ts";
import type {
  ChatHistoryEntry,
  ChatRunTiming,
  ServiceCompareRun,
  WidgetFootprint,
  WidgetPresentationRequest,
  WidgetScenario,
  WidgetSurfaceOutput,
} from "./chatPlaygroundTypes";
import { loadChatWidgetPresetCatalog } from "./chatWidgetPresetCatalog";
import {
  invokeServiceWidgetAction,
  streamServiceWidget,
  toServiceWidgetRequest,
  type ServiceWidgetActionTarget,
} from "./serviceWidgetGeneration.ts";

/** Anything thrown while reading the catalog becomes the reason the picker can explain. */
function serviceModelsFailure(reason: unknown): ServiceModelsFailure {
  if (reason instanceof ServiceModelsError) return reason.failure;
  return { reason: "unreachable", endpoint: serviceModelsPath };
}

const RETIRED_WIDGET_GENERATION_MODE_KEY = "littlepress.playground.widget-generation-mode";
const EMPTY_TIMING: ChatRunTiming = {
  toolSimulationMs: null,
  littlePressMs: null,
  observedTotalMs: null,
};

function parseMaterialData(source: string, t: (english: string, chinese: string) => string): unknown {
  if (!source.trim()) return null;
  try {
    return JSON.parse(source);
  } catch {
    throw new Error(t("Data must be valid JSON.", "数据必须是合法 JSON。"));
  }
}

function localeForSource(source: string): string {
  if (/[\u3400-\u9fff]/u.test(source)) return "zh-CN";
  return typeof navigator === "undefined" ? "en" : navigator.language || "en";
}

function formatJson(value: unknown): string {
  return value === null || value === undefined ? "" : JSON.stringify(value, null, 2);
}

function cloneHistoryEntry(entry: ChatHistoryEntry): ChatHistoryEntry {
  return structuredClone(entry);
}

function actionTargetKey(target: ServiceWidgetActionTarget): string {
  return `${target.requestId}\u0000${target.runId}\u0000${target.artifactId}`;
}

/** Owns the Widget page's session state. New generation always uses the formal service. */
export function useChatPlaygroundController({ closeLibrary }: { closeLibrary: () => void }) {
  const t = useUiText();
  const [scenarios, setScenarios] = useState<WidgetScenario[]>([]);
  const [selectedScenarioId, setSelectedScenarioIdState] = useState("");
  const selectedScenarioIdRef = useRef("");
  const setSelectedScenarioId = useCallback((id: string) => {
    selectedScenarioIdRef.current = id;
    setSelectedScenarioIdState(id);
  }, []);
  const [presetBootstrapDone, setPresetBootstrapDone] = useState(false);
  const [bakedPresets, setBakedPresets] = useState(() => new Map<string, ChatHistoryEntry>());
  const runHistory = useRunHistory("widget", decodeWidgetRun, encodeWidgetRun);
  // Runs generated or opened on this page, newest first; only runs made here know their preset.
  const history = runHistory.values;
  const saveHistory = runHistory.save;
  const [openedHistoryId, setOpenedHistoryId] = useState<string | null>(null);
  /** A finished run: keep its full page state in memory and save its record in this browser. */
  const rememberRun = useCallback((entry: ChatHistoryEntry) => {
    void saveHistory(entry.id, cloneHistoryEntry(entry));
  }, [saveHistory]);
  const sessionPreset = useCallback(
    (id: string) => history.find((entry) => entry.scenarioId === id),
    [history],
  );
  const cachedPreset = useCallback(
    (id: string) => sessionPreset(id) ?? bakedPresets.get(id),
    [bakedPresets, sessionPreset],
  );

  const abortRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const interactionRevisionRef = useRef(0);
  const serviceModelsAbortRef = useRef<AbortController | null>(null);
  const compareModelsInitializedRef = useRef(false);
  const [serviceModels, setServiceModels] = useState<ServiceModelsState>({ kind: "idle" });
  const [serviceModelId, setServiceModelId] = useState<ServiceModelChoice>(null);
  const [compareModelIds, setCompareModelIds] = useState<[string | null, string | null]>([null, null]);
  const [footprint, setFootprintState] = useState<WidgetFootprint>("medium");
  const [styleRef, setStyleRefState] = useState("neutral");
  const [userMessage, setUserMessageState] = useState("");
  const [instructions, setInstructionsState] = useState("");
  const [answerText, setAnswerTextState] = useState("");
  const [dataText, setDataTextState] = useState("");
  const editedMaterialsRef = useRef({ answer: false, data: false, instructions: false });
  const [search, setSearch] = useState("");
  const { libraryTab, setLibraryTab } = useLibraryTab("widget");
  const [stage, setStage] = useState("idle");
  const [stageDetail, setStageDetail] = useState(() =>
    t("Choose a preset or write one natural request.", "选择一个预设，或输入一条自然语言请求。"),
  );
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [presentation, setPresentation] = useState<WidgetPresentationRequest | null>(null);
  const [result, setResult] = useState<WidgetSurfaceOutput | null>(null);
  const [serviceArtifact, setServiceArtifact] = useState<SurfaceArtifact | null>(null);
  const [serviceRequest, setServiceRequest] = useState<GenerateRequest | null>(null);
  const [serviceRunId, setServiceRunId] = useState<string | null>(null);
  const [serviceIdentity, setServiceIdentity] = useState<ServiceRunIdentity | null>(null);
  const [serviceRunTerminal, setServiceRunTerminal] = useState(false);
  const [savedModel, setSavedModel] = useState<string | null>(null);
  const [savedResult, setSavedResult] = useState<WidgetSurfaceOutput | null>(null);
  const [savedPublicArtifact, setSavedPublicArtifact] = useState(false);
  // Set while a run opened from saved history is on screen: its business actions stay off, and
  // its usage is the one saved with the record.
  const [restored, setRestored] = useState<{ usage: HistoryUsage | null } | null>(null);
  const restoredHistory = restored !== null;
  const [compareRuns, setCompareRuns] = useState<ServiceCompareRun[]>([]);
  const [liveMessages, setLiveMessages] = useState<A2uiMessage[]>([]);
  const [surfaceViewRevision, setSurfaceViewRevision] = useState(0);
  const [timing, setTiming] = useState<ChatRunTiming>(EMPTY_TIMING);
  const [actionNote, setActionNote] = useState<string | null>(null);
  /** Where a question sent alone got its material: the model's own knowledge, or sample data. */
  const [materialSource, setMaterialSource] = useState<MaterialSource | null>(null);
  const [actionError, setActionError] = useState(false);
  /** The card on screen came from a next step the reader picked: what it followed on from. */
  const [followUpContext, setFollowUpContext] = useState<{ previous: string; pick: string } | null>(null);
  /** The earlier turns of the card on screen, carried into the next pick's instructions. */
  const followUpTurnsRef = useRef<FollowUpTurn[]>([]);
  /** A pick's run is going: the card it was picked from stays until the next one is complete. */
  const continuingRef = useRef(false);
  const actionTargetsRef = useRef(new Set<string>());
  const actionRevisionRef = useRef(0);

  const loadModelsForService = useCallback(() => {
    serviceModelsAbortRef.current?.abort();
    const abort = new AbortController();
    serviceModelsAbortRef.current = abort;
    setServiceModels({ kind: "loading" });
    void loadServiceModels((path, init) => window.fetch(`${apiBaseUrl}${path}`, init), abort.signal)
      .then((catalog) => {
        if (abort.signal.aborted || serviceModelsAbortRef.current !== abort) return;
        setServiceModels(catalog);
        if (!compareModelsInitializedRef.current && catalog.engine === "live") {
          const left = catalog.defaults.widget ?? catalog.models[0]?.id ?? null;
          const right = catalog.models.find((entry) => entry.id !== left)?.id ?? null;
          setCompareModelIds([left, right]);
          compareModelsInitializedRef.current = left !== null && right !== null;
        }
      })
      .catch((reason: unknown) => {
        if (abort.signal.aborted || serviceModelsAbortRef.current !== abort) return;
        setServiceModels({ kind: "error", failure: serviceModelsFailure(reason) });
      });
  }, []);

  useEffect(() => {
    try {
      window.localStorage.removeItem(RETIRED_WIDGET_GENERATION_MODE_KEY);
    } catch {
      // Storage may be disabled; the retired value is never read.
    }
    if (serviceModels.kind === "idle") loadModelsForService();
  }, [loadModelsForService, serviceModels.kind]);
  useReloadOnKeyChange(loadModelsForService);

  useEffect(() => () => {
    generationRef.current += 1;
    abortRef.current?.abort();
    serviceModelsAbortRef.current?.abort();
  }, []);

  const cancelForeground = useCallback(() => {
    setCompareRuns((current) => current.map((run) => run.status === "running"
      ? { ...run, status: "cancelled", artifact: null, serverTerminal: false, failure: { kind: "cancelled", detail: null } }
      : run));
    generationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
    setServiceRunTerminal(false);
  }, []);

  const selectedScenario = useMemo(
    () => scenarios.find((scenario) => scenario.id === selectedScenarioId) ?? null,
    [scenarios, selectedScenarioId],
  );
  const filteredScenarios = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return scenarios;
    return scenarios.filter((scenario) =>
      `${scenario.title} ${scenario.category} ${scenario.prompt}`.toLowerCase().includes(query));
  }, [scenarios, search]);

  const setFootprint = useCallback((value: WidgetFootprint) => {
    interactionRevisionRef.current += 1;
    setFootprintState(value);
  }, []);
  const setStyleRef = useCallback((value: string) => {
    interactionRevisionRef.current += 1;
    setStyleRefState(value);
  }, []);
  const setInstructions = useCallback((value: string) => {
    interactionRevisionRef.current += 1;
    editedMaterialsRef.current.instructions = true;
    setInstructionsState(value);
  }, []);
  const setAnswerText = useCallback((value: string) => {
    interactionRevisionRef.current += 1;
    editedMaterialsRef.current.answer = true;
    setAnswerTextState(value);
    setTiming((current) => ({ ...current, littlePressMs: null, observedTotalMs: null }));
  }, []);
  const setDataText = useCallback((value: string) => {
    interactionRevisionRef.current += 1;
    editedMaterialsRef.current.data = true;
    setDataTextState(value);
    setTiming((current) => ({ ...current, littlePressMs: null, observedTotalMs: null }));
  }, []);

  const clearGeneratedState = useCallback(() => {
    setRestored(null);
    setOpenedHistoryId(null);
    editedMaterialsRef.current = { answer: false, data: false, instructions: false };
    setPresentation(null);
    setAnswerTextState("");
    setDataTextState("");
    setInstructionsState("");
    setResult(null);
    setServiceArtifact(null);
    setServiceRequest(null);
    setServiceRunId(null);
    setServiceIdentity(null);
    setServiceRunTerminal(false);
    setSavedModel(null);
    setSavedResult(null);
    setSavedPublicArtifact(false);
    setLiveMessages([]);
    setCompareRuns([]);
    setTiming(EMPTY_TIMING);
    setActionNote(null);
    setMaterialSource(null);
    setFollowUpContext(null);
    followUpTurnsRef.current = [];
    setError(null);
  }, []);

  const setUserMessage = useCallback((value: string) => {
    setRestored(null);
    setOpenedHistoryId(null);
    interactionRevisionRef.current += 1;
    cancelForeground();
    setActionNote(null);
    setUserMessageState(value);
    const edited = editedMaterialsRef.current;
    if (!edited.answer) setAnswerTextState("");
    if (!edited.data) setDataTextState("");
    if (!edited.instructions) setInstructionsState("");
    setPresentation(null);
    setTiming(EMPTY_TIMING);
    setSelectedScenarioId("");
    setPresetBootstrapDone(true);
    setResult(null);
    setServiceArtifact(null);
    setServiceRequest(null);
    setServiceRunId(null);
    setServiceIdentity(null);
    setServiceRunTerminal(false);
    setSavedModel(null);
    setSavedResult(null);
    setSavedPublicArtifact(false);
    setCompareRuns([]);
    setLiveMessages([]);
    setMaterialSource(null);
    setFollowUpContext(null);
    followUpTurnsRef.current = [];
    setError(null);
    setStage(value.trim() ? "ready" : "idle");
    setStageDetail(value.trim()
      ? t("Natural request ready. Add materials if needed, then run it.", "自然语言请求已就绪。可按需补充材料，然后运行。")
      : t("Choose a preset or write one natural request.", "选择一个预设，或输入一条自然语言请求。"));
  }, [cancelForeground, setSelectedScenarioId, t]);

  const restoreCachedPreset = useCallback((cached: ChatHistoryEntry, source: "session" | "baked" = "session") => {
    setRestored(cached.restoredFromHistory ? { usage: cached.usage ?? null } : null);
    const restored = cloneHistoryEntry(cached);
    const restoredPresentation = restored.presentation ?? restored.simulation?.presentation;
    editedMaterialsRef.current = restored.editedMaterials ?? { answer: false, data: false, instructions: false };
    setSurfaceViewRevision((current) => current + 1);
    setFootprintState(restored.footprint);
    setStyleRefState(restored.styleRef);
    setPresentation(restoredPresentation);
    setAnswerTextState(restoredPresentation?.answer ?? "");
    setDataTextState(formatJson(restoredPresentation?.data));
    setInstructionsState(restoredPresentation?.instructions ?? "");
    setResult(restored.result ?? null);
    setMaterialSource(restored.materialSource ?? null);
    setServiceArtifact(restored.artifact ?? null);
    setServiceRequest(restored.serviceRequest ?? null);
    setServiceRunId(restored.serviceRunId ?? null);
    setServiceIdentity(restored.serviceIdentity ?? null);
    setServiceRunTerminal(Boolean(restored.serviceRunId));
    setSavedModel(restored.model ?? restored.result?.trace.usage.model ?? null);
    setSavedResult(source === "baked" ? restored.result ?? null : null);
    setSavedPublicArtifact(source === "baked" && Boolean(restored.artifact));
    setLiveMessages([]);
    setCompareRuns([]);
    setTiming(restored.timing);
    setError(null);
    setStage("complete");
  }, []);

  const selectScenario = useCallback((scenario: WidgetScenario) => {
    setOpenedHistoryId(null);
    interactionRevisionRef.current += 1;
    cancelForeground();
    setActionNote(null);
    setSelectedScenarioId(scenario.id);
    setPresetBootstrapDone(true);
    setUserMessageState(scenario.prompt);
    setFootprintState(scenario.request.footprint);
    setStyleRefState(scenario.request.style_ref);
    closeLibrary();
    const session = sessionPreset(scenario.id);
    const cached = session ?? bakedPresets.get(scenario.id);
    if (cached) {
      restoreCachedPreset(cached, session ? "session" : "baked");
      return;
    }
    clearGeneratedState();
    setPresentation(scenario.request);
    setAnswerTextState(scenario.request.answer ?? "");
    setDataTextState(formatJson(scenario.request.data));
    setInstructionsState(scenario.request.instructions ?? "");
    setStage("ready");
    setStageDetail(t("Preset materials are ready.", "预设材料已就绪。"));
  }, [bakedPresets, cancelForeground, clearGeneratedState, closeLibrary, restoreCachedPreset, sessionPreset, setSelectedScenarioId, t]);

  /** New widget: back to the empty start the page opens on. A running generation stops, as when a preset is opened. */
  const startNewRun = useCallback(() => {
    interactionRevisionRef.current += 1;
    cancelForeground();
    setSelectedScenarioId("");
    setPresetBootstrapDone(true);
    setUserMessageState("");
    clearGeneratedState();
    setStage("idle");
    setStageDetail(t("Choose a preset or write one natural request.", "选择一个预设，或输入一条自然语言请求。"));
  }, [cancelForeground, clearGeneratedState, setSelectedScenarioId, t]);

  // The page opens on its empty start: the catalog only fills the rail, and a preset opens
  // when the reader picks it.
  useEffect(() => {
    let live = true;
    void loadChatWidgetPresetCatalog().then((catalog) => {
      if (!live) return;
      setBakedPresets(new Map(catalog.entries.map((entry) => [entry.scenarioId!, entry])));
      setScenarios(catalog.scenarios);
      setPresetBootstrapDone(true);
    }).catch((reason: unknown) => {
      if (!live) return;
      setPresetBootstrapDone(true);
      if (interactionRevisionRef.current === 0) {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    });
    return () => {
      live = false;
      abortRef.current?.abort();
    };
  }, []);

  const presentationFromEditors = useCallback((): WidgetPresentationRequest => {
    const message = userMessage.trim();
    if (message.length > 1000) {
      throw new Error(t("Question must be at most 1,000 characters.", "问题最多 1,000 字符。"));
    }
    const base = presentation;
    return {
      project_id: base?.project_id ?? "playground-custom",
      question: message,
      answer: answerText.trim() || null,
      data: parseMaterialData(dataText, t),
      instructions: instructions.trim() || null,
      allowed_actions: base?.allowed_actions ?? [],
      required_actions: base?.required_actions ?? [],
      footprint,
      chrome: base?.chrome,
      state: base?.state ?? "success",
      style_ref: styleRef,
      locale: localeForSource(message),
      benchmark_id: selectedScenarioId || base?.benchmark_id || null,
    };
  }, [answerText, dataText, footprint, instructions, presentation, selectedScenarioId, styleRef, t, userMessage]);

  /**
   * Runs the question in the box, or a next step the reader picked (`next`): then the pick is the
   * question, the earlier turns ride in `instructions`, and the card it was picked from stays on
   * screen until the next card is complete. Resolves whether a complete card arrived.
   */
  const generate = useCallback(async (picked?: { pick: string; instructions: string; turns: FollowUpTurn[] }): Promise<boolean> => {
    // Run again on a card that came from a pick, with the pick unedited in the box: it is that
    // pick again, with the same earlier turns, not a new question that has lost them.
    const again = !picked && followUpContext !== null && userMessage.trim() === followUpContext.pick && presentation?.instructions
      ? { pick: followUpContext.pick, instructions: presentation.instructions, turns: followUpTurnsRef.current }
      : null;
    const next = picked ?? again;
    const message = next ? next.pick : userMessage.trim();
    const previousQuestion = again ? followUpContext!.previous : (presentation?.question ?? userMessage.trim());
    if (!message) {
      setError(t("Write one short user request before running the Playground.", "运行前请先输入一条简短的用户请求。"));
      return false;
    }
    if (serviceModels.kind !== "ready") {
      setError(t("Read the deployment model catalog before running.", "请先读取部署模型目录。"));
      return false;
    }
    if (serviceModels.engine === "live" && (
      serviceModels.models.length === 0
      || !serviceModelChoiceValid(serviceModels, serviceModelId)
      || (serviceModelId === null && serviceModels.defaults.widget === null)
    )) {
      setError(t("Choose an available model before running.", "运行前请选择一个可用模型。"));
      return false;
    }
    let nextPresentation: WidgetPresentationRequest;
    try {
      nextPresentation = presentationFromEditors();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    }
    if (next) {
      // A pick is a question sent alone: the knowledge call reads the earlier turns and offers new next steps.
      nextPresentation = {
        ...nextPresentation,
        question: next.pick,
        answer: null,
        data: null,
        instructions: next.instructions,
        locale: localeForSource(next.pick),
      };
    }
    if (!nextPresentation.answer && (nextPresentation.data === null || nextPresentation.data === undefined)) {
      // Sent alone, the question gets its material from the model; the Playground, as the Host,
      // asks it for next steps the reader can pick at the end of the card.
      nextPresentation = { ...nextPresentation, allowed_actions: withFollowUpAction(nextPresentation.allowed_actions) };
    }
    // Only a pick keeps the card it was picked from; Run starts from an empty card as always.
    const keepCard = Boolean(picked);
    continuingRef.current = keepCard;

    interactionRevisionRef.current += 1;
    setSurfaceViewRevision((current) => current + 1);
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    const generation = ++generationRef.current;
    const isCurrent = () => generationRef.current === generation && abortRef.current === abort;
    const observedStarted = performance.now();
    let observedServiceRunId: string | null = null;
    let observedServerTerminal = false;
    let observedMaterial: MaterialSource | null = null;
    const selectedModel = serviceModels.engine === "live" ? serviceModelId : null;
    const runIdentity = serviceRunIdentity(serviceModels, selectedModel, "widget");
    const request = toServiceWidgetRequest(nextPresentation, undefined, selectedModel);

    setRestored(null);
    setOpenedHistoryId(null);
    setIsRunning(true);
    setError(null);
    setActionNote(null);
    if (!keepCard) {
      setResult(null);
      setServiceArtifact(null);
      setFollowUpContext(null);
      followUpTurnsRef.current = [];
    }
    setServiceRequest(request);
    setServiceRunId(null);
    setServiceIdentity(runIdentity);
    setServiceRunTerminal(false);
    setSavedModel(runIdentity.modelId);
    setSavedResult(null);
    setSavedPublicArtifact(false);
    setCompareRuns([]);
    if (!keepCard) {
      setLiveMessages([]);
      setMaterialSource(null);
    }
    setTiming(EMPTY_TIMING);
    setStage("connecting");
    setStageDetail(t("Connecting to the configured generation service.", "正在连接已配置的生成服务。"));
    try {
      const completed = await streamServiceWidget(
        apiBaseUrl,
        request,
        window.fetch.bind(window),
        (event) => {
          if (!isCurrent()) return;
          setStage(event.stage);
          setStageDetail(event.detail || t("The generation service is working.", "生成服务正在处理。"));
          // A question sent alone: Cloud asked the model first and says where the material came from.
          if (event.event === "progress" && isMaterialSource(event.stage)) {
            observedMaterial = event.stage;
            if (!keepCard) setMaterialSource(event.stage);
          }
          if (event.run_id) {
            observedServiceRunId = event.run_id;
            setServiceRunId(event.run_id);
          }
          if (["completed", "failed", "cancelled"].includes(event.event)) {
            observedServerTerminal = true;
            setServiceRunTerminal(true);
          }
          // A pick's partial cards would replace the card it was picked from before the next one is ready.
          if (event.artifact && !keepCard) setServiceArtifact(event.artifact);
        },
        abort.signal,
      );
      abort.signal.throwIfAborted();
      if (!isCurrent()) return false;
      if (completed.kind === "failed") {
        if (serviceFailureHasDetailCode(completed.failure, "unknown_model")) loadModelsForService();
        throw new Error(serviceFailureText(completed.failure, t));
      }
      setPresentation(nextPresentation);
      setServiceArtifact(completed.artifact);
      if (next) {
        setLiveMessages([]);
        setMaterialSource(observedMaterial);
        setFollowUpContext({ previous: previousQuestion, pick: next.pick });
        followUpTurnsRef.current = next.turns;
        setUserMessageState(next.pick);
      }
      setServiceRunId(completed.runId);
      setServiceRunTerminal(true);
      setStage("complete");
      setStageDetail(t("The generation service returned a complete Widget.", "生成服务已返回完整组件。"));
      const completedTiming: ChatRunTiming = {
        toolSimulationMs: null,
        littlePressMs: null,
        observedTotalMs: Math.round(performance.now() - observedStarted),
      };
      setTiming(completedTiming);
      rememberRun({
        id: completed.runId,
        scenarioId: selectedScenarioId || undefined,
        title: message.length > 64 ? `${message.slice(0, 61)}...` : message,
        userMessage: message,
        createdAt: new Date().toISOString(),
        providerId: serviceModels.engine === "offline" ? "deterministic" : "public_api",
        model: runIdentity.modelId,
        footprint,
        styleRef,
        presentation: nextPresentation,
        artifact: completed.artifact,
        serviceRequest: request,
        serviceRunId: completed.runId,
        serviceIdentity: runIdentity,
        timing: completedTiming,
        editedMaterials: { ...editedMaterialsRef.current },
        materialSource: observedMaterial,
      });
      setOpenedHistoryId(completed.runId);
      setRestored(null);
      return true;
    } catch (reason) {
      if (!isCurrent()) return false;
      // A failed pick keeps the card it was picked from, so the reader can pick again.
      if (!keepCard) setServiceArtifact(null);
      if (abort.signal.aborted || (reason instanceof DOMException && reason.name === "AbortError")) return false;
      const messageText = reason instanceof Error ? reason.message : String(reason);
      const terminalUnknown = observedServiceRunId !== null && !observedServerTerminal;
      setError(messageText);
      setServiceRunTerminal(observedServerTerminal);
      setStage(terminalUnknown ? "interrupted" : "failed");
      setStageDetail(terminalUnknown
        ? t("The request ended locally before a server terminal event arrived.", "请求在本地结束，但还没有收到服务器的最终事件。")
        : messageText);
      return false;
    } finally {
      if (isCurrent()) {
        abortRef.current = null;
        setIsRunning(false);
        continuingRef.current = false;
      }
    }
  }, [followUpContext, footprint, loadModelsForService, presentation, presentationFromEditors, rememberRun, selectedScenarioId, serviceModelId, serviceModels, styleRef, t, userMessage]);

  const cancelRun = useCallback(() => {
    if (!abortRef.current) return;
    setCompareRuns((current) => current.map((run) => run.status === "running"
      ? { ...run, status: "cancelled", artifact: null, serverTerminal: false, failure: { kind: "cancelled", detail: null } }
      : run));
    generationRef.current += 1;
    abortRef.current.abort();
    abortRef.current = null;
    // Stopping a pick's run leaves the card it was picked from, so the reader can pick again.
    if (!continuingRef.current) {
      setServiceArtifact(null);
      setLiveMessages([]);
      setMaterialSource(null);
    }
    continuingRef.current = false;
    setIsRunning(false);
    setStage("cancelled");
    setStageDetail(t("The current generation was cancelled.", "当前生成已取消。"));
    setServiceRunTerminal(false);
  }, [t]);

  const compareModels = useCallback(async () => {
    const message = userMessage.trim();
    const candidates = compareModelIds;
    if (!message || serviceModels.kind !== "ready" || serviceModels.engine !== "live"
      || candidates[0] === null || candidates[1] === null || candidates[0] === candidates[1]
      || !candidates.every((id) => id !== null && serviceModels.models.some((entry) => entry.id === id))) {
      setError(t("Choose two different available models before comparison.", "对比前请选择两个不同的可用模型。"));
      return;
    }
    let nextPresentation: WidgetPresentationRequest;
    try {
      nextPresentation = presentationFromEditors();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return;
    }
    interactionRevisionRef.current += 1;
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    const generation = ++generationRef.current;
    const isCurrent = () => generationRef.current === generation && abortRef.current === abort;
    const observedStarted = performance.now();
    const requests = candidates.map((modelId) => toServiceWidgetRequest(nextPresentation, undefined, modelId));
    const serverTerminalObserved = [false, false];
    const observedMaterials: (MaterialSource | null)[] = [null, null];
    setRestored(null);
    setOpenedHistoryId(null);
    setIsRunning(true);
    setError(null);
    setResult(null);
    setServiceArtifact(null);
    setServiceRequest(null);
    setServiceRunId(null);
    setServiceIdentity(null);
    setServiceRunTerminal(false);
    setSavedModel(null);
    setSavedResult(null);
    setSavedPublicArtifact(false);
    setMaterialSource(null);
    setCompareRuns(requests.map((request, index) => ({
      modelId: candidates[index]!,
      requestId: request.request_id,
      runId: null,
      status: "running",
      serverTerminal: false,
      artifact: null,
      failure: null,
    })));
    setTiming(EMPTY_TIMING);
    setStage("comparing");
    setStageDetail(t("Comparing two formal generation requests with the same materials.", "正在用同一份材料对比两个正式生成请求。"));
    const updateRun = (index: number, update: (run: ServiceCompareRun) => ServiceCompareRun) => {
      if (!isCurrent()) return;
      setCompareRuns((current) => current.map((run, currentIndex) => currentIndex === index ? update(run) : run));
    };
    await Promise.all(requests.map(async (request, index) => {
      try {
        const completed = await streamServiceWidget(
          apiBaseUrl,
          request,
          window.fetch.bind(window),
          (event) => {
            if (["completed", "failed", "cancelled"].includes(event.event)) serverTerminalObserved[index] = true;
            if (event.event === "progress" && isMaterialSource(event.stage)) observedMaterials[index] = event.stage;
            updateRun(index, (run) => ({
              ...run,
              runId: event.run_id || run.runId,
              serverTerminal: serverTerminalObserved[index],
              artifact: event.artifact ?? run.artifact,
              materialSource: observedMaterials[index],
            }));
          },
          abort.signal,
        );
        if (!isCurrent()) return;
        if (completed.kind === "artifact") {
          rememberRun({
            id: completed.runId, title: `${message.slice(0, 64)} · ${candidates[index]}`,
            userMessage: message, createdAt: new Date().toISOString(),
            footprint: nextPresentation.footprint, styleRef: nextPresentation.style_ref,
            providerId: "public_api", model: candidates[index], presentation: nextPresentation,
            artifact: completed.artifact, serviceRequest: request, serviceRunId: completed.runId,
            serviceIdentity: serviceRunIdentity(serviceModels, candidates[index], "widget"), timing: EMPTY_TIMING,
            materialSource: observedMaterials[index],
          });
          serverTerminalObserved[index] = true;
          updateRun(index, (run) => ({
            ...run,
            status: "completed",
            serverTerminal: true,
            runId: completed.runId,
            artifact: completed.artifact,
            failure: null,
          }));
        } else {
          updateRun(index, (run) => ({
            ...run,
            status: serverTerminalObserved[index]
              ? completed.failure.kind === "cancelled" ? "cancelled" : "failed"
              : run.runId ? "unknown" : "failed",
            artifact: null,
            serverTerminal: serverTerminalObserved[index],
            failure: completed.failure,
          }));
          if (serviceFailureHasDetailCode(completed.failure, "unknown_model")) loadModelsForService();
        }
      } catch (reason) {
        if (!isCurrent()) return;
        const cancelled = abort.signal.aborted || (reason instanceof DOMException && reason.name === "AbortError");
        updateRun(index, (run) => ({
          ...run,
          status: cancelled ? "cancelled" : run.runId ? "unknown" : "failed",
          artifact: null,
          serverTerminal: false,
          failure: cancelled ? { kind: "cancelled", detail: null } : { kind: "unreachable" },
        }));
      }
    }));
    if (isCurrent()) {
      setPresentation(nextPresentation);
      setTiming({
        toolSimulationMs: null,
        littlePressMs: null,
        observedTotalMs: Math.round(performance.now() - observedStarted),
      });
      const allServerTerminal = serverTerminalObserved.every(Boolean);
      setStage(allServerTerminal ? "complete" : "interrupted");
      setStageDetail(allServerTerminal
        ? t("Both comparison requests reached a terminal state.", "两个对比请求都已结束。")
        : t("At least one comparison request ended locally before a server terminal event arrived.", "至少一个对比请求在本地结束，但还没有收到服务器的最终事件。"));
      abortRef.current = null;
      setIsRunning(false);
    }
  }, [compareModelIds, loadModelsForService, presentationFromEditors, serviceModels, t, userMessage, rememberRun]);

  const selectHistory = useCallback((entry: ChatHistoryEntry) => {
    interactionRevisionRef.current += 1;
    setPresetBootstrapDone(true);
    setOpenedHistoryId(entry.id);
    setRestored(entry.restoredFromHistory ? { usage: entry.usage ?? null } : null);
    const restoredPresentation = entry.presentation ?? entry.simulation?.presentation;
    editedMaterialsRef.current = { ...(entry.editedMaterials ?? { answer: false, data: false, instructions: false }) };
    cancelForeground();
    setActionNote(null);
    setSelectedScenarioId(entry.scenarioId ?? restoredPresentation?.benchmark_id ?? "");
    setUserMessageState(entry.userMessage);
    setFootprintState(entry.footprint);
    setStyleRefState(entry.styleRef);
    setPresentation(restoredPresentation);
    setAnswerTextState(restoredPresentation?.answer ?? "");
    setDataTextState(formatJson(restoredPresentation?.data));
    setInstructionsState(restoredPresentation?.instructions ?? "");
    setResult(entry.result ?? null);
    setMaterialSource(entry.materialSource ?? null);
    setServiceArtifact(entry.artifact ?? null);
    setServiceRequest(entry.serviceRequest ?? null);
    setServiceRunId(entry.serviceRunId ?? null);
    setServiceIdentity(entry.serviceIdentity ?? null);
    setServiceRunTerminal(Boolean(entry.serviceRunId));
    setSavedModel(entry.model ?? entry.result?.trace.usage.model ?? null);
    setSavedResult(null);
    setSavedPublicArtifact(false);
    setLiveMessages([]);
    setCompareRuns([]);
    setTiming(entry.timing);
    setError(null);
    setStage("complete");
    closeLibrary();
  }, [cancelForeground, closeLibrary, setSelectedScenarioId]);

  /** Opens a saved run, unless the reader did something else while it was being read. */
  const openHistory = useCallback(async (id: string) => {
    const revision = interactionRevisionRef.current;
    closeLibrary();
    const entry = await runHistory.open(id);
    if (!entry || interactionRevisionRef.current !== revision) return false;
    selectHistory(entry);
    return true;
  }, [runHistory.open, closeLibrary, selectHistory]);

  /** Deleting the run on screen clears it, as deleting it anywhere else would. */
  const removeHistory = useCallback(async (id?: string) => {
    const opened = openedHistoryId;
    if (await runHistory.remove(id) && opened && (id === undefined || id === opened)) clearGeneratedState();
  }, [runHistory.remove, openedHistoryId, clearGeneratedState]);

  const presetIndex = filteredScenarios.findIndex((item) => item.id === selectedScenarioId);
  const navigatePreset = useCallback((direction: -1 | 1) => {
    const index = filteredScenarios.findIndex((item) => item.id === selectedScenarioIdRef.current);
    const next = index >= 0 ? filteredScenarios[index + direction] : undefined;
    if (next) selectScenario(next);
  }, [filteredScenarios, selectScenario]);
  const adjacentPresetResults = useMemo(() => {
    if (libraryTab !== "presets" || presetIndex < 0) return [];
    return [filteredScenarios[presetIndex - 1], filteredScenarios[presetIndex + 1]].flatMap((item) => {
      const cached = item && cachedPreset(item.id);
      return cached?.result ? [cached.result] : [];
    });
  }, [cachedPreset, filteredScenarios, libraryTab, presetIndex]);

  const mainActionTarget: ServiceWidgetActionTarget | null = !isRunning
    && !restoredHistory
    && serviceRequest && serviceRunId && serviceArtifact
    && serviceRequest.request_id === serviceArtifact.request_id
    && serviceRunId === serviceArtifact.run_id
    ? { requestId: serviceRequest.request_id, runId: serviceRunId, artifactId: serviceArtifact.artifact_id }
    : null;
  actionTargetsRef.current = new Set([
    ...(mainActionTarget ? [actionTargetKey(mainActionTarget)] : []),
    ...compareRuns.flatMap((run) => run.status === "completed" && run.runId && run.artifact
      ? [actionTargetKey({ requestId: run.requestId, runId: run.runId, artifactId: run.artifact.artifact_id })]
      : []),
  ]);

  const handleActionOutcome = useCallback(async (
    invocation: ActionInvocation,
    targetOverride?: ServiceWidgetActionTarget,
  ): Promise<ActionOutcome> => {
    const action = invocation.action;
    const actionRevision = ++actionRevisionRef.current;
    // A next step the reader picked: the Playground, as the Host, runs it as the next question.
    const pick = action.kind === "event" ? followUpPick(action.name, action.payload) : null;
    if (pick) {
      if (compareRuns.length > 0 || abortRef.current !== null) {
        const message = t("Wait for the current run to finish before picking a next step.", "请等当前运行结束后再选下一步。");
        return { status: "failed", code: "action_unavailable", message, retryable: true };
      }
      const turns: FollowUpTurn[] = [
        ...followUpTurnsRef.current,
        { question: followUpTurnsRef.current.length > 0 ? null : (presentation?.question ?? userMessage.trim()), pick: pick.label },
      ];
      const carried = followUpInstructions({
        turns,
        data: artifactData(serviceArtifact),
        source: materialSource,
        own: instructions.trim() || null,
      });
      if (carried === null) {
        const message = t(
          "Your instructions leave no room for the earlier turns. Shorten them in Options → Materials, then pick again.",
          "你写的 instructions 太长，放不下前面几轮的内容。请在“选项 → 材料”里缩短后再选。",
        );
        setActionError(true);
        setActionNote(message);
        return { status: "failed", code: "instructions_too_long", message, retryable: true };
      }
      const ok = await generate({ pick: pick.label, turns, instructions: carried });
      return ok
        ? { status: "succeeded", message: "The next step was answered." }
        : { status: "failed", code: "follow_up_failed", message: t("The next step could not be answered. Pick again to retry.", "下一步没有生成出来，可以再点一次重试。"), retryable: true };
    }
    if (restoredHistory) {
      const message = t("This result was restored from history. Generate again to use business actions.", "这是从历史恢复的结果。请重新生成后使用业务操作。");
      setActionError(true);
      setActionNote(message);
      throw new Error(message);
    }
    if (action.kind !== "event") {
      const message = t("This browser-only function does not have a backend action handler.", "这个浏览器内函数没有后端 Action handler。");
      setActionError(true);
      setActionNote(message);
      return { status: "failed", code: "action_unavailable", message, retryable: false };
    }
    const target = targetOverride ?? mainActionTarget;
    if (target === null) {
      if (!serviceArtifact || savedPublicArtifact) {
        const registered = presentation?.allowed_actions.find(candidate => candidate.name === action.name);
        if (registered?.payload_schema) {
          const issues = validateHostActionPayload({ ...registered, payload_schema: registered.payload_schema }, action.payload);
          if (issues.length) {
            const message = t("Check your selection: ", "请检查选择：") + issues.map(issue => issue.message).join("; ");
            setActionError(true);
            setActionNote(message);
            return { status: "failed", code: "invalid_payload", message, retryable: true };
          }
        }
        const surfaceLabel = action.surfaceId ?? t("unknown surface", "未知 surface");
        setActionError(false);
        setActionNote(t(
          `${action.name} returned to the host from ${surfaceLabel} (${action.componentId}) with ${JSON.stringify(action.payload)}.`,
          `${action.name} 从 ${surfaceLabel}（${action.componentId}）回传给 Host，携带 ${JSON.stringify(action.payload)}。`,
        ));
        return { status: "succeeded", message: "The demo action completed." };
      }
      const message = t("This Widget has no completed backend action context. Generate it again before retrying.", "这个组件没有完整的后端 Action 上下文。请重新生成后再试。");
      setActionError(true);
      setActionNote(message);
      return { status: "failed", code: "action_unavailable", message, retryable: false };
    }
    const key = actionTargetKey(target);
    const generation = generationRef.current;
    if (!actionTargetsRef.current.has(key)) {
      const message = t("This Widget action belongs to a result that is no longer open.", "这个 Action 属于已不再打开的结果。");
      setActionError(true);
      setActionNote(message);
      return { status: "failed", code: "action_unavailable", message, retryable: false };
    }
    const invocationId = invocation.id;
    try {
      const response = await invokeServiceWidgetAction(apiBaseUrl, target, {
        invocationId,
        actionName: action.name,
        itemId: action.itemId,
        payload: action.payload,
      }, window.fetch.bind(window));
      if (generationRef.current !== generation
        || !actionTargetsRef.current.has(key)) return { status: "unknown" };
      const result = response.result;
      if (response.status !== "simulated" || response.invocation_id !== invocationId || response.action_name !== action.name
        || !result || typeof result !== "object" || !("accepted" in result) || result.accepted !== true
        || !("simulation" in result) || result.simulation !== true) return { status: "unknown" };
      // Only the latest action owns the shared note; each action keeps its own outcome.
      if (actionRevisionRef.current === actionRevision) {
        setActionError(false);
        setActionNote(t(
          `${action.name} completed in the backend demo handler: ${JSON.stringify(response.result)}.`,
          `${action.name} 已由后端演示 handler 完成：${JSON.stringify(response.result)}。`,
        ));
      }
      return { status: "succeeded", message: "The demo action completed." };
    } catch (reason) {
      if (generationRef.current !== generation
        || !actionTargetsRef.current.has(key)) return { status: "unknown" };
      const message = reason instanceof Error ? reason.message : String(reason);
      if (actionRevisionRef.current === actionRevision) {
        setActionError(true);
        setActionNote(message);
      }
      return { status: "unknown" };
    }
  }, [mainActionTarget, savedPublicArtifact, serviceArtifact, t, restoredHistory, compareRuns.length, generate, instructions, materialSource, presentation, userMessage]);

  const actionHandlerFor = useCallback((targetOverride?: ServiceWidgetActionTarget): A2uiActionHandler => ({
    canHandle(action) { return action.kind === "event"; },
    execute(invocation) { return handleActionOutcome(invocation, targetOverride); },
  }), [handleActionOutcome]);
  const actionHandler = actionHandlerFor();

  const renderedBundle = serviceArtifact ?? result ?? {};
  const surfaceState = useMemo(
    () => readA2uiSurfaceState(renderedBundle, liveMessages),
    [liveMessages, renderedBundle],
  );
  const handleInputChange = useCallback((change: A2uiInputChange) => {
    const { surfaceId } = change;
    if (!surfaceId || surfaceId !== surfaceState?.surfaceId || !change.path.startsWith("/data/")) return;
    setLiveMessages((current) => [
      ...current.filter((message) => !("updateDataModel" in message
        && message.updateDataModel.surfaceId === change.surfaceId
        && message.updateDataModel.path === change.path)),
      { version: "v1.0", updateDataModel: { surfaceId, path: change.path, value: change.value } },
    ]);
  }, [surfaceState?.surfaceId]);

  const canRunService = serviceModels.kind === "ready" && (
    serviceModels.engine === "offline"
    || (serviceModels.models.length > 0
      && serviceModelChoiceValid(serviceModels, serviceModelId)
      && (serviceModelId !== null || serviceModels.defaults.widget !== null))
  );
  const canCompareService = serviceModels.kind === "ready"
    && serviceModels.engine === "live"
    && compareModelIds[0] !== null
    && compareModelIds[1] !== null
    && compareModelIds[0] !== compareModelIds[1]
    && compareModelIds.every((id) => serviceModels.models.some((entry) => entry.id === id));

  return {
    followUpContext,
    filteredScenarios,
    presetIndex,
    navigatePreset,
    adjacentPresetResults,
    scenarioCount: scenarios.length,
    selectedScenario,
    presetBootstrapDone,
    serviceModels,
    serviceModelId,
    setServiceModelId,
    loadModelsForService,
    compareModelIds,
    setCompareModelIds,
    canRunService,
    canCompareService,
    footprint,
    setFootprint,
    styleRef,
    setStyleRef,
    userMessage,
    setUserMessage,
    instructions,
    setInstructions,
    answerText,
    setAnswerText,
    dataText,
    setDataText,
    search,
    setSearch,
    libraryTab,
    setLibraryTab,
    stage,
    stageDetail,
    isRunning,
    error,
    presentation,
    result,
    serviceArtifact,
    serviceRequest,
    serviceRunId,
    serviceIdentity,
    serviceRunTerminal,
    savedModel,
    isSavedResult: savedPublicArtifact || (result !== null && result === savedResult),
    compareRuns,
    surfaceState,
    surfaceViewRevision,
    handleInputChange,
    actionHandler,
    actionHandlerFor,
    actionNote,
    materialSource,
    actionError,
    setActionNote,
    timing,
    runHistory,
    openedHistoryId,
    restoredHistory,
    restoredUsage: restored?.usage ?? undefined,
    openHistory,
    removeHistory,
    selectScenario,
    selectHistory,
    startNewRun,
    generate,
    compareModels,
    cancelRun,
  };
}
