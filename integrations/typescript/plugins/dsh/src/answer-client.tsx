import type { Context } from "@deepseek-ai/cordis";
import {
  DisclosureRow,
  IconThinkOutlineRegular,
  JsonBlock,
  MarkdownText,
  TextShimmer,
  type MarkdownLabels,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type { ConversationNodeDefinition } from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { PropsLocale, PropsRenderFactories } from "@deepseek-ai/dsh-client-ui-slots";
import type { ChatNodeViewProps } from "@deepseek-ai/dsh-client-ui-chat/client";
import { mountAegis, type AegisHandle, type AegisSavedImage } from "@littlepress/ui-foundation-aegis";
import {
  createSurfaceStream,
  rendererStylePacks,
  themePresets,
  type SurfaceStream,
  type SurfaceStreamResult,
} from "@littlepress/renderer-web";
import {
  LittlePressAppearance,
  type A2uiActionHandler,
  type ActionOutcome,
  type AegisBlockRenderProps,
} from "@littlepress/renderer-web/react";
import {
  rendererPrintMetadata,
  rendererRegistry,
  Surface,
} from "@littlepress/renderer-web/internal/dsh";
import rendererCss from "@littlepress/renderer-web/styles.css";
import type { ScriptAsset } from "@littlepress/ui-foundation-contracts";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { z } from "zod";
import { CONFIRM_ACTION_NAME, FOLLOW_UP_EVENT } from "./answer-guide.js";
import {
  AEGIS_UI_RUNTIME_ID,
  createAnswerRemoteInfo,
  PLUGIN_RECORD_TYPE,
  REMOTE_NS,
  SUPPORTED_AEGIS_UI_VERSIONS,
  type AnswerRenderStatus,
  type AnswerStreamFrame,
  type PersistedAnswerRecord,
  type SupportedAegisUiVersion,
} from "./answer-remote-spec.js";

const ANSWER_LOCALE = "littlepress-answer" as const;

export const answerMessages = {
  en: {
    reasoning: "Reasoning",
    thinking: "Thinking",
    stopped: "Stopped",
    unknownBlock: "Unsupported block",
    copy: "Copy",
    copied: "Copied",
    footnotes: "Footnotes",
    truncated: "Truncated",
    aegisStreaming: "Preparing interactive block…",
    aegisInterrupted: "Interactive block stopped before completion.",
    actionBridgeUnavailable: "Host action bridge is unavailable.",
    actionRequestFailed: "Host action request failed.",
  },
  zh: {
    reasoning: "思考过程",
    thinking: "正在思考",
    stopped: "已停止",
    unknownBlock: "不支持的内容块",
    copy: "复制",
    copied: "已复制",
    footnotes: "脚注",
    truncated: "已截断",
    aegisStreaming: "正在准备交互内容…",
    aegisInterrupted: "回答已中断，未启动交互脚本。",
    actionBridgeUnavailable: "宿主操作通道暂不可用。",
    actionRequestFailed: "宿主操作请求失败。",
  },
};

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface LocaleNamespaceMap {
    "littlepress-answer": keyof typeof answerMessages.en;
  }
}

declare module "@deepseek-ai/dsh-client-ui-conversation/client" {
  interface ConversationStepDataMap {
    "littlepress-answer": PersistedAnswerRecord;
  }
}

export interface MountedAnswerRemote {
  streamAnswer(sessionId: string, signal?: AbortSignal): AsyncIterable<AnswerStreamFrame>;
  resyncAnswer(sessionId: string, turn: number, step: number): Promise<{ ok: boolean; value?: { ok: boolean }; error?: unknown }>;
  dispatchAction(request: Record<string, unknown>): Promise<{ ok: boolean; value?: ActionOutcome; error?: unknown }>;
  readRuntimeAsset(
    runtimeVersion: string,
    assetKey: string,
  ): Promise<{ ok: boolean; value?: { runtimeVersion?: string; assetKey: string; base64: string }; error?: unknown }>;
}

const SUPPORTED_AEGIS_UI_VERSION_SET = new Set<string>(SUPPORTED_AEGIS_UI_VERSIONS);

export interface InstalledAegisUiRuntimePin {
  id: typeof AEGIS_UI_RUNTIME_ID;
  version: SupportedAegisUiVersion;
  manifest_sha256: string;
}

export function declaredAegisUiVersion(artifact: unknown): SupportedAegisUiVersion | null {
  if (!isRecord(artifact) || !isRecord(artifact.runtime)) return null;
  if (artifact.runtime.id !== AEGIS_UI_RUNTIME_ID) return null;
  const version = artifact.runtime.version;
  if (typeof version !== "string" || !SUPPORTED_AEGIS_UI_VERSION_SET.has(version)) return null;
  return version as SupportedAegisUiVersion;
}

export function downloadExportedPng(image: AegisSavedImage): void {
  const copy = new Uint8Array(image.bytes.byteLength);
  copy.set(image.bytes);
  const blob = new Blob([copy], { type: image.mediaType });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = image.filename;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

export interface StepAnswerEntry {
  key: string;
  sessionId: string;
  turn: number;
  step: number;
  surfaceId: string;
  stream: SurfaceStream;
  status: AnswerRenderStatus;
  scripts: Record<string, string>;
  fallenBack: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  if (typeof globalThis.atob === "function") {
    const binary = globalThis.atob(base64);
    const out = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      out[index] = binary.charCodeAt(index);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(base64, "base64"));
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function mergeArtifactScripts(
  target: Record<string, string>,
  artifactScripts?: readonly ScriptAsset[] | null,
  explicitScripts?: Record<string, string>,
): void {
  if (Array.isArray(artifactScripts)) {
    for (const script of artifactScripts) {
      if (script && typeof script.asset_key === "string" && typeof script.content_base64 === "string") {
        target[script.asset_key] = script.content_base64;
      }
    }
  }
  if (explicitScripts) {
    Object.assign(target, explicitScripts);
  }
}

function detectColorMode(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  const root = document.documentElement;
  if (root.dataset.theme === "dark" || root.classList.contains("dark")) return "dark";
  if (root.dataset.theme === "light" || root.classList.contains("light")) return "light";
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

function detectLocale(): string {
  if (typeof document !== "undefined" && document.documentElement.lang) {
    return document.documentElement.lang;
  }
  if (typeof navigator !== "undefined" && navigator.language) {
    return navigator.language;
  }
  return "en-US";
}

/**
 * Client-side state store for live LP-MDX answer streams, persisted record hydration,
 * stale-update isolation, and cached Aegis runtime assets.
 */
const STREAM_RECONNECT_BASE_MS = 500;
const STREAM_RECONNECT_MAX_MS = 10_000;
const MAX_STREAM_RECONNECT_ATTEMPTS = 6;

export class ClientAnswerStore {
  readonly #entries = new Map<string, StepAnswerEntry>();
  readonly #sessionRefs = new Map<string, number>();
  readonly #sessionStreams = new Map<string, AbortController>();
  readonly #reconnects = new Map<string, { attempts: number; timer: ReturnType<typeof setTimeout> | null }>();
  readonly #listeners = new Set<() => void>();
  readonly #runtimeAssetCache = new Map<string, Promise<Uint8Array>>();
  readonly #manifestSha256Cache = new Map<SupportedAegisUiVersion, Promise<string>>();
  #remote: MountedAnswerRemote | null = null;
  #version = 0;

  setRemote(remote: MountedAnswerRemote | null): void {
    if (this.#remote !== remote) {
      this.#runtimeAssetCache.clear();
      this.#manifestSha256Cache.clear();
    }
    this.#remote = remote;
    // A new remote starts every session's reconnect budget afresh.
    for (const state of this.#reconnects.values()) {
      if (state.timer) clearTimeout(state.timer);
    }
    this.#reconnects.clear();
    if (remote) {
      for (const sessionId of this.#sessionRefs.keys()) {
        this.#startSessionStream(sessionId);
      }
      this.#notify();
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getVersion = (): number => this.#version;

  #notify(): void {
    this.#version += 1;
    for (const listener of this.#listeners) listener();
  }

  getEntry(sessionId: string, turn: number, step: number): StepAnswerEntry | undefined {
    const entry = this.#entries.get(`${sessionId}:${turn}:${step}`);
    if (!entry || entry.fallenBack) return undefined;
    return entry;
  }

  ensureFromPersisted(sessionId: string, record: PersistedAnswerRecord): StepAnswerEntry | undefined {
    if (!sessionId || !record || record.version !== 1 || !record.artifact) return undefined;
    const key = `${sessionId}:${record.turn}:${record.step}`;
    let entry = this.#entries.get(key);
    if (entry?.fallenBack) return undefined;

    if (!entry) {
      const scripts: Record<string, string> = {};
      mergeArtifactScripts(scripts, record.artifact.scripts, record.scripts);
      const stream = createSurfaceStream();
      const result = stream.snapshot(record.artifact);
      if (result.status !== "applied") return undefined;
      entry = {
        key,
        sessionId,
        turn: record.turn,
        step: record.step,
        surfaceId: record.surfaceId,
        stream,
        status: record.status,
        scripts,
        fallenBack: false,
      };
      this.#entries.set(key, entry);
      return entry;
    }

    mergeArtifactScripts(entry.scripts, record.artifact.scripts, record.scripts);
    if (entry.stream.getState() === null) {
      const result = entry.stream.snapshot(record.artifact);
      if (result.status === "applied") {
        entry.status = record.status;
      }
    }
    return entry;
  }

  applyFrame(frame: AnswerStreamFrame): SurfaceStreamResult | null {
    const key = `${frame.sessionId}:${frame.turn}:${frame.step}`;

    if (frame.kind === "fallback") {
      const existing = this.#entries.get(key);
      if (existing) {
        existing.fallenBack = true;
      } else {
        this.#entries.set(key, {
          key,
          sessionId: frame.sessionId,
          turn: frame.turn,
          step: frame.step,
          surfaceId: frame.surfaceId,
          stream: createSurfaceStream(),
          status: "interrupted",
          scripts: {},
          fallenBack: true,
        });
      }
      this.#notify();
      return null;
    }

    let entry = this.#entries.get(key);
    if (entry && entry.fallenBack) {
      return null;
    }

    // Ignore late streaming frames targeting a step that is already completed or interrupted.
    if (entry && (entry.status === "done" || entry.status === "interrupted") && frame.status === "streaming") {
      return { status: "ignored", reason: "stale" } as unknown as SurfaceStreamResult;
    }

    if (!entry) {
      if (frame.kind === "update") {
        // Cannot apply an update before any snapshot exists; request a resync.
        void this.#remote?.resyncAnswer(frame.sessionId, frame.turn, frame.step).catch(() => {});
        return { status: "needs_snapshot", reason: "no_snapshot" };
      }
      const scripts: Record<string, string> = {};
      mergeArtifactScripts(scripts, frame.artifact.scripts, frame.scripts);
      entry = {
        key,
        sessionId: frame.sessionId,
        turn: frame.turn,
        step: frame.step,
        surfaceId: frame.surfaceId,
        stream: createSurfaceStream(),
        status: frame.status,
        scripts,
        fallenBack: false,
      };
      this.#entries.set(key, entry);
      const result = entry.stream.snapshot(frame.artifact);
      this.#notify();
      return result;
    }

    // Never allow a frame from another surface to overwrite this step.
    if (entry.surfaceId !== frame.surfaceId) {
      return { status: "needs_snapshot", reason: "surface_mismatch" };
    }

    if (frame.kind === "update") {
      const result = entry.stream.update(frame.update);
      if (result.status === "needs_snapshot" && (result.reason === "base_mismatch" || result.reason === "no_snapshot")) {
        void this.#remote?.resyncAnswer(frame.sessionId, frame.turn, frame.step).catch(() => {});
      }
      if (result.status === "applied") {
        entry.status = frame.status;
        this.#notify();
      }
      return result;
    }

    mergeArtifactScripts(entry.scripts, frame.artifact.scripts, frame.scripts);
    const result = entry.stream.snapshot(frame.artifact);
    if (result.status === "applied" || frame.kind === "complete") {
      entry.status = frame.status;
    }
    this.#notify();
    return result;
  }

  /**
   * Tie a session's live stream and in-memory answer/script cache to mounted chat views.
   * When the last view for `sessionId` unmounts (leaving the session), the stream is aborted
   * and its cached artifacts/scripts are freed; returning later restores history from DSH records.
   */
  retainSession(sessionId: string): () => void {
    if (!sessionId) return () => {};
    const nextCount = (this.#sessionRefs.get(sessionId) ?? 0) + 1;
    this.#sessionRefs.set(sessionId, nextCount);
    this.#startSessionStream(sessionId);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.#sessionRefs.get(sessionId) ?? 0;
      if (current > 1) {
        this.#sessionRefs.set(sessionId, current - 1);
        return;
      }
      this.#sessionRefs.delete(sessionId);
      // Defer cleanup one microtask so React StrictMode remounts do not churn active streams.
      queueMicrotask(() => {
        if (!this.#sessionRefs.has(sessionId)) {
          this.#releaseSessionNow(sessionId);
        }
      });
    };
  }

  hasActiveStream(sessionId: string): boolean {
    return this.#sessionStreams.has(sessionId);
  }

  #startSessionStream(sessionId: string): void {
    if (!sessionId || !this.#remote || this.#sessionStreams.has(sessionId)) return;
    const remote = this.#remote;
    const controller = new AbortController();
    this.#sessionStreams.set(sessionId, controller);

    void (async () => {
      const startedAt = Date.now();
      let iterator: AsyncIterator<AnswerStreamFrame> | null = null;
      const onAbort = () => {
        void iterator?.return?.().catch(() => {});
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });
      try {
        // Inside the try: a transport that throws synchronously must still release the session.
        iterator = remote.streamAnswer(sessionId, controller.signal)[Symbol.asyncIterator]();
        while (!controller.signal.aborted) {
          const next = await iterator.next();
          if (next.done || controller.signal.aborted) break;
          this.applyFrame(next.value);
        }
      } catch {
        // Stream may end on disconnect or session disposal.
      } finally {
        controller.signal.removeEventListener("abort", onAbort);
        if (this.#sessionStreams.get(sessionId) === controller) {
          this.#sessionStreams.delete(sessionId);
          // The stream ended on its own (disconnect or Host error) while a view still shows the session.
          if (!controller.signal.aborted && this.#remote === remote && this.#sessionRefs.has(sessionId)) {
            // A connection that stayed up for a while was healthy: start the backoff afresh. Counting
            // by uptime, not by frames, keeps idle sessions reconnecting and caps flapping Hosts.
            if (Date.now() - startedAt >= STREAM_RECONNECT_MAX_MS) this.#reconnects.delete(sessionId);
            this.#scheduleReconnect(sessionId);
          }
        }
      }
    })();
  }

  /**
   * Reopen a session stream that ended while still retained, with exponential backoff. Frames sent
   * while it was closed may be lost, so every step still streaming asks the Host for a fresh snapshot.
   */
  #scheduleReconnect(sessionId: string): void {
    const state = this.#reconnects.get(sessionId) ?? { attempts: 0, timer: null };
    if (state.timer || state.attempts >= MAX_STREAM_RECONNECT_ATTEMPTS) return;
    const delay = Math.min(STREAM_RECONNECT_BASE_MS * 2 ** state.attempts, STREAM_RECONNECT_MAX_MS);
    state.attempts += 1;
    state.timer = setTimeout(() => {
      state.timer = null;
      const remote = this.#remote;
      if (!remote || !this.#sessionRefs.has(sessionId) || this.#sessionStreams.has(sessionId)) return;
      this.#startSessionStream(sessionId);
      for (const entry of this.#entries.values()) {
        if (entry.sessionId === sessionId && entry.status === "streaming" && !entry.fallenBack) {
          void remote.resyncAnswer(sessionId, entry.turn, entry.step).then((response) => {
            // The Host no longer knows the step (it fell back, restarted, or evicted it): stop waiting.
            if (response.ok && response.value?.ok === false && entry.status === "streaming" && this.#entries.get(entry.key) === entry) {
              entry.fallenBack = true;
              this.#notify();
            }
          }, () => {});
        }
      }
    }, delay);
    this.#reconnects.set(sessionId, state);
  }

  #releaseSessionNow(sessionId: string): void {
    const reconnect = this.#reconnects.get(sessionId);
    if (reconnect?.timer) clearTimeout(reconnect.timer);
    this.#reconnects.delete(sessionId);
    const controller = this.#sessionStreams.get(sessionId);
    if (controller) {
      this.#sessionStreams.delete(sessionId);
      controller.abort();
    }
    for (const [key, entry] of this.#entries.entries()) {
      if (entry.sessionId === sessionId) {
        this.#entries.delete(key);
      }
    }
  }

  async readRuntimeAsset(runtimeVersion: string, assetKey: string): Promise<Uint8Array> {
    if (!SUPPORTED_AEGIS_UI_VERSION_SET.has(runtimeVersion)) {
      throw new Error(`Unsupported runtime version: ${runtimeVersion}`);
    }
    const cacheKey = `${runtimeVersion}\0${assetKey}`;
    const cached = this.#runtimeAssetCache.get(cacheKey);
    if (cached) return cached;
    if (!this.#remote) throw new Error("LittlePress remote transport is unavailable.");
    const remote = this.#remote;
    const pending = (async () => {
      const response = await remote.readRuntimeAsset(runtimeVersion, assetKey);
      if (
        !response.ok
        || !response.value?.base64
        || (response.value.runtimeVersion !== undefined && response.value.runtimeVersion !== runtimeVersion)
        || (response.value.assetKey !== undefined && response.value.assetKey !== assetKey)
      ) {
        throw new Error(`Failed to read runtime asset ${runtimeVersion}/${assetKey}.`);
      }
      return base64ToUint8Array(response.value.base64);
    })();
    this.#runtimeAssetCache.set(cacheKey, pending);
    try {
      return await pending;
    } catch (error) {
      if (this.#runtimeAssetCache.get(cacheKey) === pending) {
        this.#runtimeAssetCache.delete(cacheKey);
      }
      throw error;
    }
  }

  async installedUiManifestSha256(runtimeVersion: SupportedAegisUiVersion): Promise<string> {
    let pending = this.#manifestSha256Cache.get(runtimeVersion);
    if (!pending) {
      pending = (async () => {
        const bytes = await this.readRuntimeAsset(runtimeVersion, "manifest.json");
        return sha256Hex(bytes);
      })();
      this.#manifestSha256Cache.set(runtimeVersion, pending);
      pending.catch(() => {
        if (this.#manifestSha256Cache.get(runtimeVersion) === pending) {
          this.#manifestSha256Cache.delete(runtimeVersion);
        }
      });
    }
    return pending;
  }

  async installedUiRuntimePin(runtimeVersion: SupportedAegisUiVersion): Promise<InstalledAegisUiRuntimePin> {
    return {
      id: AEGIS_UI_RUNTIME_ID,
      version: runtimeVersion,
      manifest_sha256: await this.installedUiManifestSha256(runtimeVersion),
    };
  }

  async dispatchAction(
    sessionId: string,
    turn: number,
    step: number,
    surfaceId: string,
    actionName: string,
    payload: Record<string, unknown>,
    messages?: { bridgeUnavailable?: string; requestFailed?: string },
  ): Promise<ActionOutcome> {
    if (!this.#remote) {
      return {
        status: "failed",
        code: "rpc_unavailable",
        message: messages?.bridgeUnavailable ?? answerMessages.en.actionBridgeUnavailable,
        retryable: false,
      };
    }
    const response = await this.#remote.dispatchAction({
      actionName,
      payload,
      sessionId,
      turn,
      step,
      surfaceId,
    });
    if (!response.ok || !response.value) {
      return {
        status: "failed",
        code: "rpc_error",
        message: messages?.requestFailed ?? answerMessages.en.actionRequestFailed,
        retryable: false,
      };
    }
    return response.value;
  }

  dispose(): void {
    this.#sessionRefs.clear();
    for (const controller of this.#sessionStreams.values()) controller.abort();
    this.#sessionStreams.clear();
    this.#entries.clear();
    this.#listeners.clear();
    this.#runtimeAssetCache.clear();
    this.#manifestSha256Cache.clear();
  }
}

export const answerRecordDefinition: ConversationNodeDefinition = {
  kind: "littlepress-answer",
  match(event: unknown) {
    if (!isRecord(event) || event.type !== PLUGIN_RECORD_TYPE || !isRecord(event.data)) return null;
    const data = event.data;
    if (data.version !== 1 || typeof data.turn !== "number" || typeof data.step !== "number") return null;
    return { id: `${data.turn}:${data.step}`, role: "start" as const };
  },
  start(_context, match) {
    return (match.event as unknown as { data: PersistedAnswerRecord }).data;
  },
  update(_context, match) {
    return (match.event as unknown as { data: PersistedAnswerRecord }).data;
  },
  buildLocationData({ state }, scope) {
    if (scope !== "step" || !isRecord(state) || typeof state.turn !== "number" || typeof state.step !== "number") {
      return null;
    }
    return {
      kind: "step" as const,
      turn: state.turn,
      step: state.step,
      key: "littlepress-answer" as const,
      value: state as unknown as PersistedAnswerRecord,
    };
  },
};

function InlineAegisBlockHost({
  blockProps,
  entry,
  answerStatus,
  store,
  t,
}: {
  blockProps: AegisBlockRenderProps;
  entry: StepAnswerEntry;
  answerStatus: AnswerRenderStatus;
  store: ClientAnswerStore;
  t: PropsLocale<typeof ANSWER_LOCALE>["t"];
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<AegisHandle | null>(null);
  const [status, setStatus] = useState<string>("loading");
  const [failedFallback, setFailedFallback] = useState(false);

  useEffect(() => {
    // Defense in depth: never boot QuickJS while streaming or on an interrupted turn.
    if (answerStatus !== "done") return;
    const node = hostRef.current;
    if (!node) return;
    let cancelled = false;
    setFailedFallback(false);

    void (async () => {
      try {
        const declaredVersion = declaredAegisUiVersion(blockProps.artifact);
        if (!declaredVersion) {
          if (!cancelled) {
            setStatus("fallback");
            setFailedFallback(true);
          }
          return;
        }
        const runtimePin = await store.installedUiRuntimePin(declaredVersion);
        if (cancelled || !hostRef.current) return;
        const handle = mountAegis(hostRef.current, {
          artifact: blockProps.artifact,
          policy: {
            enabled: true,
            runtimes: [runtimePin],
            surfaceActions: [],
            registeredActions: [],
            clientEffects: [],
            fallbackText: blockProps.fallbackText,
          },
          readSource: async (assetKey) => {
            const base64 = entry.scripts[assetKey];
            if (typeof base64 !== "string") {
              throw new Error(`Missing compiled script asset: ${assetKey}`);
            }
            return base64ToUint8Array(base64);
          },
          readRuntimeAsset: async (runtime, assetKey, { maxBytes }) => {
            if (
              runtime.id !== runtimePin.id
              || runtime.version !== runtimePin.version
              || runtime.manifest_sha256 !== runtimePin.manifest_sha256
            ) {
              throw new Error(`Unsupported runtime pin: ${runtime.id}@${runtime.version}`);
            }
            const bytes = await store.readRuntimeAsset(runtimePin.version, assetKey);
            if (bytes.byteLength > maxBytes) {
              throw new Error(`Runtime asset exceeds maxBytes: ${runtimePin.version}/${assetKey}`);
            }
            return bytes;
          },
          stateBinding: {
            getSnapshot: () => ({ revision: 0, inputs: {} }),
            subscribe: () => () => {},
            commitOutput: async () => ({ revision: 0, inputs: {} }),
          },
          actions: {},
          saveImage: downloadExportedPng,
          autoHeight: true,
          ...(blockProps.maxHeight === undefined ? {} : { maxHeight: blockProps.maxHeight }),
          environment: {
            theme: detectColorMode(),
            locale: detectLocale(),
            reducedMotion: typeof window !== "undefined"
              && typeof window.matchMedia === "function"
              && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          },
          onStatus: (next) => {
            if (cancelled) return;
            setStatus(next.status);
            if (next.status === "fallback" || next.status === "failed") {
              setFailedFallback(true);
            }
          },
        });
        handleRef.current = handle;
      } catch {
        if (!cancelled) {
          setStatus("fallback");
          setFailedFallback(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      handleRef.current?.dispose();
      handleRef.current = null;
    };
  }, [answerStatus, blockProps.artifact, blockProps.fallbackText, blockProps.maxHeight, entry, store]);

  if (answerStatus !== "done") {
    return (
      <div
        className="lp-aegis-block-placeholder"
        data-lp-aegis-block={blockProps.componentId}
        data-lp-aegis-state={answerStatus}
        role="status"
      >
        {t(answerStatus === "interrupted" ? "aegisInterrupted" : "aegisStreaming")}
      </div>
    );
  }

  if (failedFallback) {
    return (
      <p
        className="lp-body a2ui-fallback-text"
        data-lp-aegis-block={blockProps.componentId}
        data-lp-aegis-status={status}
      >
        {blockProps.fallbackText}
      </p>
    );
  }

  return (
    <div
      data-lp-aegis-block={blockProps.componentId}
      data-lp-aegis-state={answerStatus}
      data-lp-aegis-status={status}
      style={{ marginBlock: "6px", width: "100%", minWidth: 0 }}
    >
      <div
        ref={hostRef}
        data-lp-aegis-mount={blockProps.componentId}
        style={{ width: "100%", minWidth: 0 }}
      />
    </div>
  );
}

function ShadowAnswerSurface({
  entry,
  answerStatus,
  store,
  actionHandler,
  t,
}: {
  entry: StepAnswerEntry;
  answerStatus: AnswerRenderStatus;
  store: ClientAnswerStore;
  actionHandler: A2uiActionHandler;
  t: PropsLocale<typeof ANSWER_LOCALE>["t"];
}) {
  const [shadowRoot, setShadowRoot] = useState<ShadowRoot | null>(null);
  const attach = useCallback((element: HTMLDivElement | null) => {
    if (element) {
      setShadowRoot(element.shadowRoot ?? element.attachShadow({ mode: "open" }));
    }
  }, []);

  const renderAegisBlock = useCallback(
    (blockProps: AegisBlockRenderProps) => (
      <InlineAegisBlockHost
        key={blockProps.componentId}
        blockProps={blockProps}
        entry={entry}
        answerStatus={answerStatus}
        store={store}
        t={t}
      />
    ),
    [answerStatus, entry, store, t],
  );

  const colorMode = detectColorMode();
  const content = (
    <>
      <style>{`:host{display:block;min-width:0;width:100%;font-family:system-ui,sans-serif}*{box-sizing:border-box}${rendererCss}.a2ui-surface[data-frame="none"]{background:transparent;padding:0}`}</style>
      <div data-lp-shadow-inner="true">
        <LittlePressAppearance theme={themePresets.neutral} colorMode={colorMode}>
          <Surface
            stream={entry.stream}
            layout="flow"
            frame="none"
            registry={rendererRegistry}
            stylePacks={rendererStylePacks}
            componentMetadata={rendererPrintMetadata}
            actionHandler={actionHandler}
            renderAegisBlock={renderAegisBlock}
          />
        </LittlePressAppearance>
      </div>
    </>
  );

  return (
    <div
      ref={attach}
      data-lp-surface-host="true"
      data-lp-surface-id={entry.surfaceId}
      data-lp-answer-status={entry.status}
      style={{ minWidth: 0, width: "100%" }}
    >
      {shadowRoot && createPortal(content, shadowRoot)}
    </div>
  );
}

function NativeImageGallery({
  blocks,
  loadImage,
}: {
  blocks: readonly unknown[];
  loadImage?: (attachment: never) => Promise<string>;
}) {
  const [urls, setUrls] = useState<Record<number, string>>({});

  useEffect(() => {
    if (!loadImage) return;
    let cancelled = false;
    blocks.forEach((block, index) => {
      if (isRecord(block) && block.kind === "image" && block.attachment) {
        Promise.resolve(loadImage(block.attachment as never))
          .then((url) => {
            if (!cancelled && typeof url === "string" && url) {
              setUrls((previous) => ({ ...previous, [index]: url }));
            }
          })
          .catch(() => {});
      }
    });
    return () => {
      cancelled = true;
    };
  }, [blocks, loadImage]);

  const images = blocks
    .map((block, index) => ({ block, index }))
    .filter(({ block }) => isRecord(block) && block.kind === "image");
  if (images.length === 0) return null;

  return (
    <div data-lp-native-images="true" style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "6px" }}>
      {images.map(({ index }) =>
        urls[index] ? (
          <img
            key={index}
            src={urls[index]}
            alt={`attachment-${index}`}
            style={{ maxWidth: "280px", borderRadius: "6px", display: "block" }}
          />
        ) : null,
      )}
    </div>
  );
}

const THINK_ICON = <IconThinkOutlineRegular size={14} />;

function AnswerReasoningRow({
  text,
  running,
  useDisclosure,
  renderFactorySlot,
  markdownLabels,
  t,
}: {
  text: string;
  running: boolean;
  useDisclosure?: () => { expanded: boolean; toggle: () => void };
  renderFactorySlot?: PropsRenderFactories["renderFactorySlot"];
  markdownLabels: MarkdownLabels;
  t: PropsLocale<typeof ANSWER_LOCALE>["t"];
}) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const disclosure = useDisclosure ? useDisclosure() : undefined;
  const expanded = disclosure ? Boolean(disclosure.expanded) : localExpanded;
  const toggle = disclosure ? disclosure.toggle : () => setLocalExpanded((value) => !value);

  const firstLine = useMemo(() => {
    const newline = text.indexOf("\n");
    const raw = newline === -1 ? text : text.slice(0, newline);
    return raw.replaceAll("**", "").trim();
  }, [text]);

  return (
    <div data-lp-reasoning-disclosure="true" data-lp-reasoning-open={String(expanded)}>
      <DisclosureRow
        icon={THINK_ICON}
        title={t(running ? "thinking" : "reasoning")}
        running={running}
        open={expanded}
        expandable
        expandOnRowClick
        onToggle={toggle}
        collapsedContent={firstLine ? (
          <span style={{ fontSize: "12px", color: "var(--dsw-alias-label-secondary, #6b7280)", marginLeft: "6px" }}>
            <TextShimmer>{firstLine}</TextShimmer>
          </span>
        ) : undefined}
      >
        {expanded ? (
          <div data-lp-reasoning-body="true" style={{ padding: "4px 0 8px 20px" }}>
            {renderFactorySlot
              ? renderFactorySlot("conversation.chat.reasoning.content", { text, running })
              : <MarkdownText text={text} streaming={running} labels={markdownLabels} variant="compact" />}
          </div>
        ) : undefined}
      </DisclosureRow>
    </div>
  );
}

type AssistantNodeProps = Omit<ChatNodeViewProps<"assistant-step">, "t"> & PropsLocale<typeof ANSWER_LOCALE> & {
  sessionId?: string;
};

export function createAnswerActionHandler(
  store: Pick<ClientAnswerStore, "dispatchAction">,
  target: {
    sessionId: string;
    turn: number;
    step: number;
    surfaceId: string;
    messages?: { bridgeUnavailable?: string; requestFailed?: string };
  },
): A2uiActionHandler {
  return {
    // DSH handles only the Host events it implements (confirm and follow-up); openUrl falls through
    // to the renderer's default opener, and openSource stays declined so code/file sources show previews.
    canHandle: (action) =>
      action.kind === "event" && (action.name === CONFIRM_ACTION_NAME || action.name === FOLLOW_UP_EVENT),
    execute: async (invocation) => {
      const payload = isRecord(invocation.action.payload) ? invocation.action.payload : {};
      return store.dispatchAction(
        target.sessionId,
        target.turn,
        target.step,
        target.surfaceId,
        invocation.action.name,
        payload,
        target.messages,
      );
    },
  };
}

export function createAssistantStepView(store: ClientAnswerStore) {
  return memo(function LittlePressAssistantNodeView(props: AssistantNodeProps) {
    const {
      node,
      groupPart,
      useDisclosure,
      loadImage,
      renderFactorySlot,
      sessionId,
      t,
    } = props;
    const data = node.data;

    const markdownLabels = useMemo<MarkdownLabels>(
      () => ({
        code: { copyLabel: t("copy"), copiedLabel: t("copied") },
        footnotes: t("footnotes"),
      }),
      [t],
    );

    useEffect(() => {
      if (!sessionId) return undefined;
      return store.retainSession(sessionId);
    }, [sessionId]);

    useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);

    const stepDataSource = useMemo(() => {
      const loc = node.location;
      if (loc?.kind === "step" && loc.step?.data?.source) {
        return loc.step.data.source("littlepress-answer");
      }
      return null;
    }, [node.location]);

    const persistedRecord = useSyncExternalStore(
      useCallback(
        (listener: () => void) => (stepDataSource ? stepDataSource.subscribe(listener) : () => {}),
        [stepDataSource],
      ),
      useCallback(
        () => (stepDataSource ? (stepDataSource.getSnapshot() as PersistedAnswerRecord | undefined) : undefined),
        [stepDataSource],
      ),
      useCallback(
        () => (stepDataSource ? (stepDataSource.getSnapshot() as PersistedAnswerRecord | undefined) : undefined),
        [stepDataSource],
      ),
    );

    const liveEntry = sessionId ? store.getEntry(sessionId, data.turn, data.step) : undefined;
    const entry = useMemo(() => {
      if (liveEntry) return liveEntry;
      if (persistedRecord && sessionId) {
        return store.ensureFromPersisted(sessionId, persistedRecord);
      }
      return undefined;
    }, [liveEntry, persistedRecord, sessionId]);

    const actionHandler = useMemo<A2uiActionHandler>(
      () => createAnswerActionHandler(store, {
        sessionId: sessionId ?? "",
        turn: data.turn,
        step: data.step,
        surfaceId: entry?.surfaceId ?? "",
        messages: {
          bridgeUnavailable: t("actionBridgeUnavailable"),
          requestFailed: t("actionRequestFailed"),
        },
      }),
      [data.step, data.turn, entry?.surfaceId, sessionId, t],
    );

    const reasoningBlocks = data.blocks.filter(
      (block): block is Extract<typeof block, { kind: "reasoning" }> =>
        block.kind === "reasoning" && typeof block.text === "string" && block.text.trim() !== "",
    );
    const textBlocks = data.blocks.filter(
      (block): block is Extract<typeof block, { kind: "text" }> => block.kind === "text",
    );
    const unknownBlocks = data.blocks.filter(
      (block) =>
        block.kind !== "text"
        && block.kind !== "reasoning"
        && block.kind !== "image"
        && block.kind !== "tool-call",
    );

    const streaming = data.status === "running";
    const isInterrupted = data.status === "interrupted" || entry?.status === "interrupted";

    const hasVisible = streaming
      || isInterrupted
      || Boolean(entry)
      || data.blocks.some((block) => block.kind !== "tool-call");
    if (!hasVisible) return null;

    if (groupPart === "reasoning") {
      if (reasoningBlocks.length === 0) return null;
      return (
        <div data-lp-assistant-turn={data.turn} data-lp-assistant-step={data.step} data-lp-part="reasoning">
          {reasoningBlocks.map((block, index) => (
            <AnswerReasoningRow
              key={index}
              text={block.text}
              running={streaming && index === reasoningBlocks.length - 1}
              useDisclosure={useDisclosure}
              renderFactorySlot={renderFactorySlot}
              markdownLabels={markdownLabels}
              t={t}
            />
          ))}
        </div>
      );
    }

    const showReasoningInline = groupPart === undefined && reasoningBlocks.length > 0;

    if (entry) {
      return (
        <div
          data-lp-assistant-turn={data.turn}
          data-lp-assistant-step={data.step}
          data-lp-mode="littlepress-surface"
          data-lp-status={data.status}
        >
          {showReasoningInline && reasoningBlocks.map((block, index) => (
            <AnswerReasoningRow
              key={index}
              text={block.text}
              running={streaming && index === reasoningBlocks.length - 1}
              useDisclosure={useDisclosure}
              renderFactorySlot={renderFactorySlot}
              markdownLabels={markdownLabels}
              t={t}
            />
          ))}
          <ShadowAnswerSurface
            entry={entry}
            answerStatus={entry.status}
            store={store}
            actionHandler={actionHandler}
            t={t}
          />
          <NativeImageGallery blocks={data.blocks} loadImage={loadImage} />
          {isInterrupted && (
            <div data-lp-stopped="true" style={{ fontSize: "12px", color: "var(--dsw-alias-label-secondary, #b45309)", marginTop: "4px" }}>
              {t("stopped")}
            </div>
          )}
        </div>
      );
    }

    return (
      <div
        data-lp-assistant-turn={data.turn}
        data-lp-assistant-step={data.step}
        data-lp-mode="native-markdown"
        data-lp-status={data.status}
      >
        {showReasoningInline && reasoningBlocks.map((block, index) => (
          <AnswerReasoningRow
            key={index}
            text={block.text}
            running={streaming && index === reasoningBlocks.length - 1}
            useDisclosure={useDisclosure}
            renderFactorySlot={renderFactorySlot}
            markdownLabels={markdownLabels}
            t={t}
          />
        ))}
        {textBlocks.map((block, index) => (
          <MarkdownText key={index} text={block.text} streaming={streaming} labels={markdownLabels} />
        ))}
        <NativeImageGallery blocks={data.blocks} loadImage={loadImage} />
        {unknownBlocks.map((block, index) => (
          <JsonBlock
            key={`unknown-${index}`}
            label={t("unknownBlock")}
            payload={"block" in block ? block.block : block}
            truncatedLabel={(total) => `${t("truncated")} (${total})`}
          />
        ))}
        {isInterrupted && (
          <div data-lp-stopped="true" style={{ fontSize: "12px", color: "var(--dsw-alias-label-secondary, #b45309)", marginTop: "4px" }}>
            {t("stopped")}
          </div>
        )}
      </div>
    );
  });
}

/**
 * Install the interactive LP-MDX answer stream, durable StepLocation projection, and
 * in-place `assistant-step` node override when DSH's Typert remote client is available.
 */
export function installInteractiveAnswers(ctx: Context): void {
  ctx.inject(["remote", "slots", "locale", "uiConversation"], (child) => {
    const store = new ClientAnswerStore();
    child.effect(() => () => store.dispose());
    child.effect(() => child.locale.register(ANSWER_LOCALE, answerMessages));
    child.effect(() => child.uiConversation.events.register(answerRecordDefinition));

    const AssistantStepView = createAssistantStepView(store);
    child.slots.inject("conversation.chat.node", () =>
      child.slots.register(
        {
          name: "conversation.chat.node",
          key: "assistant-step",
          priority: -10,
          locale: ANSWER_LOCALE,
        },
        AssistantStepView as never,
      ),
    );

    const remoteInfo = createAnswerRemoteInfo(z);
    const remoteClient = (child as unknown as {
      remote?: { $mount: (info: unknown) => Promise<void> };
      get: (key: string) => MountedAnswerRemote | undefined;
    });
    if (remoteClient.remote?.$mount) {
      void remoteClient.remote.$mount(remoteInfo).then(() => {
        const mounted = remoteClient.get(`remote.${REMOTE_NS}`);
        if (mounted) store.setRemote(mounted);
      }).catch(() => {});
    }
  });
}
