import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createUserMessage, type ContentBlock } from "@deepseek-ai/dsh-llm";
import { appendPluginRecord, type Session, type SessionEvent } from "@deepseek-ai/dsh-session";
import type {} from "@deepseek-ai/dsh-system-prompt";
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { z } from "zod";
import {
  AnswerStream,
  answerSystemPrompt,
  type CloudAnswerCompiler,
} from "@littlepress/harness-integrations";
import type { ActionOutcome, AnswerSource, JsonObject, ScriptAsset, SurfaceArtifact } from "@littlepress/ui-foundation-contracts";
import {
  executeHostAnswerAction,
  FOLLOW_UP_EVENT,
  HOST_ANSWER_ACTIONS,
  HOST_ANSWER_INSTRUCTIONS,
  HOST_SOURCE_INSTRUCTIONS,
} from "./answer-guide.js";
import {
  createAnswerRemoteInfo,
  PLUGIN_RECORD_TYPE,
  REMOTE_NS,
  SUPPORTED_AEGIS_UI_VERSIONS,
  type AnswerStreamFrame,
  type HostActionDispatchRequest,
  type PersistedAnswerRecord,
  type RuntimeAssetResponse,
  type SupportedAegisUiVersion,
} from "./answer-remote-spec.js";
import { presentationContext } from "./presentation.js";

const ALLOWED_AEGIS_UI_VERSIONS = new Set<string>(SUPPORTED_AEGIS_UI_VERSIONS);
const ALLOWED_AEGIS_RUNTIME_ASSETS = new Set([
  "manifest.json",
  "bootstrap.html",
  "bootstrap.js",
  "display.js",
  "worker.js",
  "scene3d.js",
]);

const MAX_BACKLOG_FRAMES_PER_SESSION = 64;
const MAX_FINALIZED_STEPS_PER_SESSION = 8;
const MAX_SURFACE_ID_LENGTH = 140;
const GUIDE_FETCH_TIMEOUT_MS = 10_000;

interface FinalizedStepEntry {
  artifact: SurfaceArtifact;
  scripts?: Record<string, string>;
  status: "done" | "interrupted";
}

type AnswerCompiler = Pick<CloudAnswerCompiler, "compile" | "getAuthoringGuide">;

interface CachedAuthoringGuide {
  guide: string;
  sha256: string;
}

export interface AnswerHostOptions {
  isEnabled: () => boolean;
  getCompiler: () => AnswerCompiler | undefined;
  getLocale: () => string;
  onFrame?: (frame: AnswerStreamFrame) => void;
  minIntervalMs?: number;
  runtimeAssetsDir?: string;
}

interface TurnSnapshot {
  turn: number;
  enabled: boolean;
  compiler: AnswerCompiler | undefined;
  locale: string;
  guide?: string;
  guideSha256?: string;
  guideReady: Promise<boolean>;
}

interface ActiveStepState {
  sessionId: string;
  turn: number;
  step: number;
  surfaceId: string;
  stream: AnswerStream;
  compiler: AnswerCompiler;
  locale: string;
  data?: JsonObject;
  sources?: AnswerSource[];
  text: string;
  scripts: Map<string, string>;
  latestArtifact: SurfaceArtifact | null;
  latestRevision: number;
  delivery: Promise<void>;
  settled: boolean;
}

function sanitizeSurfaceId(sessionId: string, turn: number, step: number): string {
  const cleanSession = sessionId.replace(/[^A-Za-z0-9._:-]/gu, "-").replace(/^[^A-Za-z0-9]+/u, "") || "session";
  const suffix = `.t${turn}.s${step}`;
  const prefix = "lp.";
  const maxBody = Math.max(1, MAX_SURFACE_ID_LENGTH - prefix.length - suffix.length);
  return `${prefix}${cleanSession.slice(0, maxBody)}${suffix}`;
}

function textFromBlocks(blocks: readonly ContentBlock[]): string {
  return blocks
    .flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []))
    .join("\n");
}

function collectScripts(target: Map<string, string>, scripts?: readonly ScriptAsset[] | null): Record<string, string> | undefined {
  if (scripts) {
    for (const script of scripts) {
      if (script && typeof script.asset_key === "string" && typeof script.content_base64 === "string") {
        target.set(script.asset_key, script.content_base64);
      }
    }
  }
  return target.size > 0 ? Object.fromEntries(target) : undefined;
}

function resolveDefaultRuntimeAssetsDir(runtimeVersion: SupportedAegisUiVersion): string {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const bundled = resolve(moduleDir, "../assets/aegis-quickjs-ui", runtimeVersion);
  if (existsSync(join(bundled, "manifest.json"))) {
    return bundled;
  }
  const packageManifest = fileURLToPath(
    import.meta.resolve(`@littlepress/ui-foundation-aegis/assets/aegis-quickjs-ui/${runtimeVersion}/manifest.json`),
  );
  return dirname(packageManifest);
}

export function readBundledRuntimeAsset(
  runtimeVersion: string,
  assetKey: string,
  runtimeAssetsDir?: string,
): RuntimeAssetResponse {
  if (!ALLOWED_AEGIS_UI_VERSIONS.has(runtimeVersion)) {
    throw new Error(`Invalid runtime version: ${runtimeVersion}`);
  }
  const safeName = basename(assetKey);
  if (safeName !== assetKey || !ALLOWED_AEGIS_RUNTIME_ASSETS.has(safeName)) {
    throw new Error(`Invalid runtime asset key: ${assetKey}`);
  }
  const version = runtimeVersion as SupportedAegisUiVersion;
  const dir = runtimeAssetsDir
    ? join(runtimeAssetsDir, version)
    : resolveDefaultRuntimeAssetsDir(version);
  const bytes = readFileSync(join(dir, safeName));
  return {
    runtimeVersion: version,
    assetKey: safeName,
    base64: bytes.toString("base64"),
  };
}

function sessionIdOf(agent: Agent | undefined, session?: Session): string {
  const raw = session?.id ?? agent?.session?.id ?? (agent as { id?: unknown } | undefined)?.id;
  return typeof raw === "string" ? raw : "";
}

function optionalAnswerData(agent: Agent | undefined): JsonObject | undefined {
  const materials = presentationContext(agent)?.data;
  if (!materials || Object.keys(materials).length === 0) return undefined;
  return materials as JsonObject;
}

function optionalAnswerSources(agent: Agent | undefined): AnswerSource[] | undefined {
  const sources = presentationContext(agent)?.answerSources;
  return sources?.length ? sources : undefined;
}

/** The longest follow-up question a `followUp` event may send as a new user turn. */
const MAX_FOLLOW_UP_QUERY = 2000;

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined, onAbortValue: T): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(onAbortValue);
  return new Promise<T>((resolvePromise) => {
    const onAbort = () => resolvePromise(onAbortValue);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolvePromise(value);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolvePromise(onAbortValue);
      },
    );
  });
}

/**
 * Coordinates LP-MDX prompt injection, live AnswerStream compilation, Typert Remote fan-out,
 * Host confirmation actions, and durable `plugin:littlepress/answer` persistence.
 */
export class AnswerHostController {
  readonly #options: AnswerHostOptions;
  readonly #guideCache = new WeakMap<AnswerCompiler, CachedAuthoringGuide>();
  readonly #guideInFlight = new WeakMap<AnswerCompiler, Promise<CachedAuthoringGuide>>();
  readonly #turnSnapshots = new Map<string, TurnSnapshot>();
  readonly #pendingStreams = new Map<string, { turn: number; step: number; text: string }>();
  readonly #activeSteps = new Map<string, ActiveStepState>();
  readonly #finalizedSteps = new Map<string, Map<string, FinalizedStepEntry>>();
  readonly #sessionEpochs = new Map<string, number>();
  readonly #subscribers = new Map<string, Set<(frame: AnswerStreamFrame) => void>>();
  readonly #backlog = new Map<string, AnswerStreamFrame[]>();
  readonly #agents = new Map<string, Agent>();
  #disposed = false;

  constructor(options: AnswerHostOptions) {
    this.#options = options;
  }

  /** Read-only summary of the active turn snapshot (including cached authoring guide SHA-256). */
  getTurnSnapshot(sessionId: string): { turn: number; enabled: boolean; guideSha256?: string } | undefined {
    const snap = this.#turnSnapshots.get(sessionId);
    if (!snap) return undefined;
    return {
      turn: snap.turn,
      enabled: snap.enabled,
      ...(snap.guideSha256 ? { guideSha256: snap.guideSha256 } : {}),
    };
  }

  /** Whether the current turn for `sessionId` has interactive LP-MDX answers enabled. */
  isTurnEnabled(sessionId: string): boolean {
    const snap = this.#turnSnapshots.get(sessionId);
    if (snap) return snap.enabled;
    return Boolean(this.#options.isEnabled() && this.#options.getCompiler());
  }

  /** Synchronous prompt section text for `ctx.systemPrompt.section` (warm cache fast-path). */
  promptSectionText(agent: Agent | undefined, sessionId: string): string {
    const snap = this.#turnSnapshots.get(sessionId);
    if (snap) {
      return snap.enabled && snap.guide ? this.#renderPrompt(agent, snap.guide) : "";
    }
    const compiler = this.#options.getCompiler();
    if (!this.#options.isEnabled() || !compiler) return "";
    const cached = this.#guideCache.get(compiler);
    return cached ? this.#renderPrompt(agent, cached.guide) : "";
  }

  /** Async prompt resolution used in the `system-prompt/assemble` waterfall before model calls. */
  async resolvePromptSectionText(
    agent: Agent | undefined,
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const snap = this.#turnSnapshots.get(sessionId);
    if (snap) {
      const ok = await raceWithAbort(snap.guideReady, signal, false);
      return ok && snap.enabled && snap.guide ? this.#renderPrompt(agent, snap.guide) : "";
    }
    const compiler = this.#options.getCompiler();
    if (!this.#options.isEnabled() || !compiler) return "";
    const loaded = await raceWithAbort(
      this.#loadAuthoringGuide(compiler).catch(() => undefined),
      signal,
      undefined,
    );
    return loaded ? this.#renderPrompt(agent, loaded.guide) : "";
  }

  /** Snapshot toggle, compiler, and authoring guide once at turn start so prompt & rendering match. */
  snapshotTurn(sessionId: string, turn: number): TurnSnapshot {
    this.#pendingStreams.delete(sessionId);
    const compiler = this.#options.getCompiler();
    const wantEnabled = Boolean(this.#options.isEnabled() && compiler);
    const locale = this.#options.getLocale();
    if (!wantEnabled || !compiler) {
      const disabled: TurnSnapshot = {
        turn,
        enabled: false,
        compiler: undefined,
        locale,
        guideReady: Promise.resolve(false),
      };
      this.#turnSnapshots.set(sessionId, disabled);
      return disabled;
    }

    const cached = this.#guideCache.get(compiler);
    if (cached) {
      const snapshot: TurnSnapshot = {
        turn,
        enabled: true,
        compiler,
        locale,
        guide: cached.guide,
        guideSha256: cached.sha256,
        guideReady: Promise.resolve(true),
      };
      this.#turnSnapshots.set(sessionId, snapshot);
      return snapshot;
    }

    const snapshot: TurnSnapshot = {
      turn,
      enabled: true,
      compiler,
      locale,
      guideReady: Promise.resolve(false),
    };
    snapshot.guideReady = this.#loadAuthoringGuide(compiler).then(
      (loaded) => {
        snapshot.guide = loaded.guide;
        snapshot.guideSha256 = loaded.sha256;
        return true;
      },
      () => {
        // Fail closed: if fetching the authoring guide fails, treat this turn as OFF (native rendering).
        snapshot.enabled = false;
        snapshot.compiler = undefined;
        snapshot.guide = undefined;
        snapshot.guideSha256 = undefined;
        return false;
      },
    );
    this.#turnSnapshots.set(sessionId, snapshot);
    return snapshot;
  }

  handleSessionEvent(agent: Agent | undefined, session: Session, event: SessionEvent): void {
    const sessionId = sessionIdOf(agent, session);
    if (!sessionId) return;

    if (event.type === "turn/start") {
      this.snapshotTurn(sessionId, event.data.turn);
      return;
    }

    if (event.type === "assistant/message") {
      const turn = Number(event.data.turn);
      const step = Number(event.data.step);
      const interrupted = Boolean(event.data.interrupted);
      const content = event.data.message.content;
      void this.#finalizeStep(agent, session, sessionId, turn, step, content, interrupted);
    }
  }

  handleAssistantStream(agent: Agent | undefined, frame: unknown): void {
    const sessionId = sessionIdOf(agent);
    if (!sessionId || !frame || typeof frame !== "object") return;
    const record = frame as Record<string, unknown>;

    if (record.type === "start") {
      const turn = Number(record.turn);
      const step = Number(record.step);
      if (!Number.isFinite(turn) || !Number.isFinite(step)) return;
      const snap = this.#turnSnapshots.get(sessionId) ?? this.snapshotTurn(sessionId, turn);
      if (!snap.enabled || !snap.compiler) return;
      if (snap.guide) {
        this.#pendingStreams.delete(sessionId);
        this.#startStep(agent, sessionId, turn, step, snap.compiler, snap.locale);
        return;
      }
      const pending = { turn, step, text: "" };
      this.#pendingStreams.set(sessionId, pending);
      const stepKey = `${sessionId}:${turn}:${step}`;
      const epoch = this.#sessionEpoch(sessionId);
      void snap.guideReady.then((ok) => {
        if (this.#isSessionDisposed(sessionId, epoch)) return;
        if (this.#pendingStreams.get(sessionId) !== pending) return;
        this.#pendingStreams.delete(sessionId);
        if (!ok || !snap.enabled || !snap.compiler || !snap.guide) return;
        if (this.#activeSteps.has(stepKey) || this.#getFinalizedStep(sessionId, turn, step)) return;
        const started = this.#startStep(agent, sessionId, turn, step, snap.compiler, snap.locale);
        if (pending.text.length > 0) {
          started.text = pending.text;
          started.stream.append(pending.text);
        }
      });
      return;
    }

    if (record.type === "chunk") {
      const chunk = record.chunk as Record<string, unknown> | undefined;
      if (chunk?.type !== "text-delta" || typeof chunk.text !== "string" || chunk.text.length === 0) return;
      const active = this.#findLatestActiveStep(sessionId);
      if (active && !active.settled) {
        active.text += chunk.text;
        active.stream.append(chunk.text);
        return;
      }
      const pending = this.#pendingStreams.get(sessionId);
      if (pending) {
        pending.text += chunk.text;
      }
    }
  }

  resync(sessionId: string, turn: number, step: number): { ok: boolean } {
    const stepKey = `${sessionId}:${turn}:${step}`;
    const active = this.#activeSteps.get(stepKey);
    if (active) {
      // A settled step is compiling its final snapshot, which the complete frame will carry.
      if (!active.settled) active.stream.resync();
      return { ok: true };
    }
    const finalized = this.#getFinalizedStep(sessionId, turn, step);
    if (finalized) {
      this.#emitFrame(sessionId, {
        kind: "snapshot",
        sessionId,
        turn,
        step,
        surfaceId: finalized.artifact.surface_id,
        revision: finalized.artifact.revision,
        status: finalized.status,
        artifact: finalized.artifact,
        ...(finalized.scripts ? { scripts: finalized.scripts } : {}),
      });
      return { ok: true };
    }
    return { ok: false };
  }

  dispatchAction(request: HostActionDispatchRequest): ActionOutcome {
    const actionName = typeof request?.actionName === "string" ? request.actionName : "";
    if (actionName === FOLLOW_UP_EVENT) return this.#followUp(request);
    return executeHostAnswerAction(actionName, request?.payload, this.#options.getLocale());
  }

  /** Track the agent that owns `sessionId`, so a `followUp` event can start its next turn. */
  attachAgent(sessionId: string, agent: Agent): () => void {
    this.#agents.set(sessionId, agent);
    return () => {
      if (this.#agents.get(sessionId) === agent) this.#agents.delete(sessionId);
    };
  }

  /** Send a suggested follow-up question as the user's next turn. */
  #followUp(request: HostActionDispatchRequest): ActionOutcome {
    const zh = this.#options.getLocale().toLowerCase().startsWith("zh");
    const raw = request?.payload?.query;
    const query = typeof raw === "string" ? raw.trim() : "";
    if (!query || query.length > MAX_FOLLOW_UP_QUERY) {
      return {
        status: "failed",
        code: "invalid_payload",
        message: zh
          ? "追问需要 1 到 2000 个字符的问题。"
          : "A follow-up needs a question of 1 to 2000 characters.",
        retryable: false,
      };
    }
    const agent = typeof request.sessionId === "string" ? this.#agents.get(request.sessionId) : undefined;
    if (!agent) {
      return {
        status: "failed",
        code: "unavailable",
        message: zh ? "当前对话未在 DSH 中打开。" : "This conversation is not open in DSH.",
        retryable: false,
      };
    }
    agent.followup(createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: query }] }));
    return { status: "succeeded", message: zh ? "已发送追问" : "Follow-up sent" };
  }

  readRuntimeAsset(runtimeVersion: string, assetKey: string): RuntimeAssetResponse {
    return readBundledRuntimeAsset(runtimeVersion, assetKey, this.#options.runtimeAssetsDir);
  }

  async *subscribe(sessionId: string, signal?: AbortSignal): AsyncIterable<AnswerStreamFrame> {
    const queue: AnswerStreamFrame[] = [];
    let wake: (() => void) | null = null;
    const push = (frame: AnswerStreamFrame) => {
      queue.push(frame);
      if (wake) {
        const fn = wake;
        wake = null;
        fn();
      }
    };

    const buffered = this.#backlog.get(sessionId);
    if (buffered && buffered.length > 0) {
      for (const item of buffered) queue.push(item);
      this.#backlog.delete(sessionId);
    }

    let set = this.#subscribers.get(sessionId);
    if (!set) {
      set = new Set();
      this.#subscribers.set(sessionId, set);
    }
    set.add(push);

    const onAbort = () => {
      if (wake) {
        const fn = wake;
        wake = null;
        fn();
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      while (!signal?.aborted) {
        if (queue.length > 0) {
          yield queue.shift()!;
          continue;
        }
        await new Promise<void>((resolveWait) => {
          wake = resolveWait;
        });
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      set.delete(push);
      if (set.size === 0) this.#subscribers.delete(sessionId);
    }
  }

  disposeSession(sessionId: string): void {
    this.#sessionEpochs.set(sessionId, this.#sessionEpoch(sessionId) + 1);
    this.#turnSnapshots.delete(sessionId);
    this.#pendingStreams.delete(sessionId);
    this.#backlog.delete(sessionId);
    this.#finalizedSteps.delete(sessionId);
    for (const [key, step] of this.#activeSteps.entries()) {
      if (step.sessionId === sessionId) {
        step.settled = true;
        step.stream.cancel();
        this.#activeSteps.delete(key);
      }
    }
  }

  dispose(): void {
    this.#disposed = true;
    for (const step of this.#activeSteps.values()) {
      step.settled = true;
      step.stream.cancel();
    }
    this.#activeSteps.clear();
    this.#finalizedSteps.clear();
    this.#pendingStreams.clear();
    this.#turnSnapshots.clear();
    this.#backlog.clear();
    this.#subscribers.clear();
  }

  #sessionEpoch(sessionId: string): number {
    return this.#sessionEpochs.get(sessionId) ?? 0;
  }

  #isSessionDisposed(sessionId: string, epoch: number): boolean {
    return this.#disposed || this.#sessionEpoch(sessionId) !== epoch;
  }

  #getFinalizedStep(sessionId: string, turn: number, step: number): FinalizedStepEntry | undefined {
    return this.#finalizedSteps.get(sessionId)?.get(`${turn}:${step}`);
  }

  #recordFinalizedStep(sessionId: string, turn: number, step: number, entry: FinalizedStepEntry): void {
    let bucket = this.#finalizedSteps.get(sessionId);
    if (!bucket) {
      bucket = new Map();
      this.#finalizedSteps.set(sessionId, bucket);
    }
    const key = `${turn}:${step}`;
    bucket.delete(key);
    bucket.set(key, entry);
    while (bucket.size > MAX_FINALIZED_STEPS_PER_SESSION) {
      const oldestKey = bucket.keys().next().value;
      if (oldestKey === undefined) break;
      bucket.delete(oldestKey);
    }
  }

  #renderPrompt(agent: Agent | undefined, guide: string): string {
    const data = optionalAnswerData(agent);
    const sources = optionalAnswerSources(agent);
    return answerSystemPrompt(guide, {
      instructions: sources ? `${HOST_ANSWER_INSTRUCTIONS}\n\n${HOST_SOURCE_INSTRUCTIONS}` : HOST_ANSWER_INSTRUCTIONS,
      actions: HOST_ANSWER_ACTIONS,
      ...(data ? { data } : {}),
      ...(sources ? { sources } : {}),
    });
  }

  #loadAuthoringGuide(compiler: AnswerCompiler): Promise<CachedAuthoringGuide> {
    const cached = this.#guideCache.get(compiler);
    if (cached) return Promise.resolve(cached);
    const existing = this.#guideInFlight.get(compiler);
    if (existing) return existing;
    const promise = (async () => {
      const guide = await compiler.getAuthoringGuide(AbortSignal.timeout(GUIDE_FETCH_TIMEOUT_MS));
      if (typeof guide !== "string" || !guide.trim()) {
        throw new Error("Authoring guide response was empty.");
      }
      const entry: CachedAuthoringGuide = {
        guide,
        sha256: createHash("sha256").update(guide, "utf8").digest("hex"),
      };
      this.#guideCache.set(compiler, entry);
      return entry;
    })().finally(() => {
      if (this.#guideInFlight.get(compiler) === promise) {
        this.#guideInFlight.delete(compiler);
      }
    });
    this.#guideInFlight.set(compiler, promise);
    return promise;
  }

  #startStep(
    agent: Agent | undefined,
    sessionId: string,
    turn: number,
    step: number,
    compiler: AnswerCompiler,
    locale: string,
  ): ActiveStepState {
    const stepKey = `${sessionId}:${turn}:${step}`;
    const existing = this.#activeSteps.get(stepKey);
    if (existing) {
      existing.settled = true;
      existing.stream.cancel();
      this.#activeSteps.delete(stepKey);
    }

    const surfaceId = sanitizeSurfaceId(sessionId, turn, step);
    const data = optionalAnswerData(agent);
    const sources = optionalAnswerSources(agent);
    const stream = new AnswerStream({
      compiler,
      surfaceId,
      locale,
      format: "lp-mdx",
      actions: [...HOST_ANSWER_ACTIONS],
      ...(data ? { data } : {}),
      ...(sources ? { sources } : {}),
      ...(this.#options.minIntervalMs === undefined ? {} : { minIntervalMs: this.#options.minIntervalMs }),
    });

    const state: ActiveStepState = {
      sessionId,
      turn,
      step,
      surfaceId,
      stream,
      compiler,
      locale,
      ...(data ? { data } : {}),
      ...(sources ? { sources } : {}),
      text: "",
      scripts: new Map(),
      latestArtifact: null,
      latestRevision: 0,
      delivery: Promise.resolve(),
      settled: false,
    };

    // Serialize frame emissions so script bytes always arrive before or with any frame referencing them.
    stream.onSnapshot((artifact) => {
      state.delivery = state.delivery.then(() => {
        if (state.settled) return;
        state.latestArtifact = artifact;
        state.latestRevision = Math.max(state.latestRevision, artifact.revision);
        const scripts = collectScripts(state.scripts, artifact.scripts);
        const createSurface = artifact.messages[0]?.createSurface as
          | { dataModel?: { runtimeState?: { answerState?: unknown } } }
          | undefined;
        const frameStatus = createSurface?.dataModel?.runtimeState?.answerState === "done" ? "done" : "streaming";
        this.#emitFrame(sessionId, {
          kind: "snapshot",
          sessionId,
          turn,
          step,
          surfaceId,
          revision: artifact.revision,
          status: frameStatus,
          artifact,
          ...(scripts ? { scripts } : {}),
        });
      });
    });

    stream.onUpdate((update) => {
      state.delivery = state.delivery.then(() => {
        if (state.settled) return;
        state.latestRevision = Math.max(state.latestRevision, update.revision);
        this.#emitFrame(sessionId, {
          kind: "update",
          sessionId,
          turn,
          step,
          surfaceId,
          revision: update.revision,
          status: "streaming",
          update,
        });
      });
    });

    this.#activeSteps.set(stepKey, state);
    return state;
  }

  #findLatestActiveStep(sessionId: string): ActiveStepState | undefined {
    let found: ActiveStepState | undefined;
    for (const candidate of this.#activeSteps.values()) {
      if (candidate.sessionId === sessionId && !candidate.settled) {
        found = candidate;
      }
    }
    return found;
  }

  async #finalizeStep(
    agent: Agent | undefined,
    session: Session,
    sessionId: string,
    turn: number,
    step: number,
    content: readonly ContentBlock[],
    interrupted: boolean,
  ): Promise<void> {
    const stepKey = `${sessionId}:${turn}:${step}`;
    const epoch = this.#sessionEpoch(sessionId);
    const pending = this.#pendingStreams.get(sessionId);
    if (pending && pending.turn === turn && pending.step === step) {
      this.#pendingStreams.delete(sessionId);
    }
    const snap = this.#turnSnapshots.get(sessionId);
    if (snap && snap.turn === turn) {
      await snap.guideReady;
    }
    if (this.#isSessionDisposed(sessionId, epoch)) {
      return;
    }
    let active = this.#activeSteps.get(stepKey);
    const finalText = textFromBlocks(content);

    // Tool-call-only or empty steps have no prose to render as an answer surface.
    if (!finalText.trim()) {
      if (active) {
        active.settled = true;
        active.stream.cancel();
        this.#activeSteps.delete(stepKey);
      }
      return;
    }

    if (!active) {
      if (!snap || snap.turn !== turn || !snap.enabled || !snap.compiler || !snap.guide) {
        return;
      }
      active = this.#startStep(agent, sessionId, turn, step, snap.compiler, snap.locale);
      active.text = finalText;
      active.stream.append(finalText);
    }

    if (interrupted) {
      active.settled = true;
      active.stream.cancel();
      await active.delivery.catch(() => {});
      if (this.#isSessionDisposed(sessionId, epoch)) {
        return;
      }

      let interruptedArtifact: SurfaceArtifact | null = null;
      try {
        // Recompile the full received text with done=false at an advancing revision so delivered updates
        // are never rolled back to an older snapshot while answerState stays "streaming" (no QuickJS).
        interruptedArtifact = await this.#compileAfterDelivered(active, finalText, false);
      } catch {
        // Fall back to native Markdown rather than persisting a potentially truncated snapshot.
        interruptedArtifact = null;
      }

      if (this.#isSessionDisposed(sessionId, epoch) || this.#activeSteps.get(stepKey) !== active) {
        return;
      }

      if (!interruptedArtifact) {
        this.#activeSteps.delete(stepKey);
        this.#emitFrame(sessionId, {
          kind: "fallback",
          sessionId,
          turn,
          step,
          surfaceId: active.surfaceId,
          reason: "interrupted_compile_failed",
        });
        return;
      }

      const scripts = collectScripts(active.scripts, interruptedArtifact.scripts);
      this.#recordFinalizedStep(sessionId, turn, step, {
        artifact: interruptedArtifact,
        ...(scripts ? { scripts } : {}),
        status: "interrupted",
      });
      this.#activeSteps.delete(stepKey);

      this.#emitFrame(sessionId, {
        kind: "complete",
        sessionId,
        turn,
        step,
        surfaceId: active.surfaceId,
        revision: interruptedArtifact.revision,
        status: "interrupted",
        artifact: interruptedArtifact,
        ...(scripts ? { scripts } : {}),
      });

      this.#persistRecord(session, {
        version: 1,
        turn,
        step,
        surfaceId: active.surfaceId,
        status: "interrupted",
        artifact: interruptedArtifact,
        ...(scripts ? { scripts } : {}),
      });
      return;
    }

    // Normal completion: ensure any tail delta present in assistant/message is compiled in the final pass.
    const current = active;
    let finish: () => Promise<SurfaceArtifact> = () => current.stream.finish();
    if (finalText.length > current.text.length && finalText.startsWith(current.text)) {
      const tail = finalText.slice(current.text.length);
      current.text = finalText;
      current.stream.append(tail);
    } else if (finalText !== current.text) {
      // The chunks diverged from the authoritative final text. A fresh AnswerStream would restart at
      // revision 1, below what the client already shows, so its final snapshot would be ignored as
      // stale. Stop the stream and compile the final text above every delivered revision instead.
      current.settled = true;
      current.stream.cancel();
      current.text = finalText;
      finish = async () => {
        await current.delivery.catch(() => {});
        return this.#compileAfterDelivered(current, finalText, true);
      };
    }

    try {
      const finalArtifact = await finish();
      await active.delivery;
      if (this.#isSessionDisposed(sessionId, epoch) || this.#activeSteps.get(stepKey) !== active) {
        return;
      }
      active.settled = true;
      const scripts = collectScripts(active.scripts, finalArtifact.scripts);
      this.#recordFinalizedStep(sessionId, turn, step, {
        artifact: finalArtifact,
        ...(scripts ? { scripts } : {}),
        status: "done",
      });
      this.#activeSteps.delete(stepKey);

      this.#emitFrame(sessionId, {
        kind: "complete",
        sessionId,
        turn,
        step,
        surfaceId: active.surfaceId,
        revision: finalArtifact.revision,
        status: "done",
        artifact: finalArtifact,
        ...(scripts ? { scripts } : {}),
      });

      this.#persistRecord(session, {
        version: 1,
        turn,
        step,
        surfaceId: active.surfaceId,
        status: "done",
        artifact: finalArtifact,
        ...(scripts ? { scripts } : {}),
      });
    } catch {
      // A newer stream for the same step replaced this one while it compiled; leave it alone.
      if (this.#isSessionDisposed(sessionId, epoch) || this.#activeSteps.get(stepKey) !== active) {
        return;
      }
      active.settled = true;
      active.stream.cancel();
      this.#activeSteps.delete(stepKey);
      // Do not persist a failed compile; tell the live client to fall back to native MarkdownText.
      this.#emitFrame(sessionId, {
        kind: "fallback",
        sessionId,
        turn,
        step,
        surfaceId: active.surfaceId,
        reason: "compile_failed",
      });
    }
  }

  /** Compile `answer` for a step at a revision above everything already delivered to the client. */
  #compileAfterDelivered(active: ActiveStepState, answer: string, done: boolean): Promise<SurfaceArtifact> {
    const revision = Math.max(active.latestRevision, active.latestArtifact?.revision ?? 0) + 1;
    return active.compiler.compile({
      contract_version: "1.0",
      request_id: `${active.surfaceId}.${done ? "f" : "i"}${revision}`,
      surface_id: active.surfaceId,
      revision,
      answer,
      done,
      locale: active.locale,
      format: "lp-mdx",
      actions: [...HOST_ANSWER_ACTIONS],
      ...(active.data ? { data: active.data } : {}),
      ...(active.sources ? { sources: active.sources } : {}),
    });
  }

  #persistRecord(session: Session, record: PersistedAnswerRecord): void {
    // appendPluginRecord must not re-enter synchronously inside session/event dispatch.
    queueMicrotask(() => {
      try {
        appendPluginRecord(
          session,
          PLUGIN_RECORD_TYPE as Parameters<typeof appendPluginRecord>[1],
          record as Parameters<typeof appendPluginRecord>[2],
        );
      } catch {
        // Session may have been disposed before persistence flushed.
      }
    });
  }

  #emitFrame(sessionId: string, frame: AnswerStreamFrame): void {
    this.#options.onFrame?.(frame);
    const subs = this.#subscribers.get(sessionId);
    if (subs && subs.size > 0) {
      for (const push of subs) push(frame);
      return;
    }
    let list = this.#backlog.get(sessionId);
    if (!list) {
      list = [];
      this.#backlog.set(sessionId, list);
    }
    list.push(frame);
    if (list.length > MAX_BACKLOG_FRAMES_PER_SESSION) {
      list.splice(0, list.length - MAX_BACKLOG_FRAMES_PER_SESSION);
    }
  }
}

/** Register the Typert Remote service exposing Answer streaming, Host actions, and Aegis runtime assets. */
export function registerAnswerRemoteService(ctx: Context, controller: AnswerHostController): void {
  const remoteInfo = createAnswerRemoteInfo(z);
  const typert = (ctx as unknown as { typert?: { remotes?: { register: (info: unknown) => (() => void) | void } } }).typert;
  if (!typert?.remotes) return;
  const disposeRemote = typert.remotes.register(remoteInfo);
  if (typeof disposeRemote === "function") {
    ctx.effect(() => disposeRemote);
  }

  class LittlePressAnswerRemoteService extends TypertRemoteService {
    constructor(serviceCtx: Context) {
      super(serviceCtx, REMOTE_NS);
    }

    @Remote({ mode: "stream" })
    async *streamAnswer(sessionId: string, signal?: AbortSignal): AsyncIterable<AnswerStreamFrame> {
      yield* controller.subscribe(sessionId, signal);
    }

    @Remote
    async resyncAnswer(sessionId: string, turn: number, step: number) {
      return controller.resync(sessionId, turn, step);
    }

    @Remote
    async dispatchAction(request: HostActionDispatchRequest): Promise<ActionOutcome> {
      return controller.dispatchAction(request);
    }

    @Remote
    async readRuntimeAsset(runtimeVersion: string, assetKey: string): Promise<RuntimeAssetResponse> {
      return controller.readRuntimeAsset(runtimeVersion, assetKey);
    }
  }

  new LittlePressAnswerRemoteService(ctx);
}

/** Attach per-agent prompt injection and streaming/session listeners for interactive LP-MDX answers. */
export function attachAnswerHostToAgent(
  agentCtx: Context,
  agent: Agent,
  controller: AnswerHostController,
): void {
  const sessionId = sessionIdOf(agent);
  if (!sessionId) return;

  agentCtx.inject(["systemPrompt"], (promptCtx) => {
    promptCtx.systemPrompt.section({
      name: "littlepress.lp-mdx",
      order: 9900,
      interpolate: false,
      text: () => controller.promptSectionText(agent, sessionId),
    });
    promptCtx.on("system-prompt/assemble", async (assembly, context, next) => {
      const text = await controller.resolvePromptSectionText(agent, sessionId, context.signal);
      const section = assembly.sections.find((item) => item.name === "littlepress.lp-mdx");
      if (section) {
        section.text = text;
        section.interpolate = false;
      }
      return next();
    });
  });

  agentCtx.on("session/event", (session, event) => {
    if (session === agent.session) {
      controller.handleSessionEvent(agent, session, event);
    }
  });

  (agentCtx as unknown as { on: (event: string, listener: (payload: { agent?: Agent; frame?: unknown }) => void) => () => void }).on(
    "agent/assistant-stream",
    ({ agent: streamAgent, frame }) => {
      if (streamAgent === agent) {
        controller.handleAssistantStream(agent, frame);
      }
    },
  );

  agentCtx.effect(() => controller.attachAgent(sessionId, agent));
  agentCtx.effect(() => () => {
    controller.disposeSession(sessionId);
  });
}
