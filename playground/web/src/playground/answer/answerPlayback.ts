import type { SurfaceStream, SurfaceStreamResult } from "@littlepress/renderer-web";
import { apiBaseUrl } from "../playgroundApi.ts";
import { isRecord, readHttpFailure, serviceFailureText, sseBlocks, sseData } from "../flow/serviceStream.ts";
import type { AnswerAction, AnswerFormat } from "./answerSamples.ts";

export const answerStreamPath = "/api/service/answers/stream";
export const answerGuidePath = "/api/service/answers/authoring-guide";

/** What the page has received so far: what a Host sends and what the renderer made of it. */
export type PlaybackCounts = { snapshots: number; updates: number; ignored: number; refused: string[]; revision: number | null };

export type PlaybackOutcome =
  | { kind: "done"; revision: number }
  | { kind: "stopped" }
  | { kind: "failed"; message: string };

export type PlayAnswerRequest = {
  answer: string;
  locale: string;
  format?: AnswerFormat;
  actions?: readonly AnswerAction[];
  data?: Record<string, unknown>;
};

export type AuthoringGuideResult =
  | { kind: "ok"; format: "lp-mdx"; guide: string; sha256: string }
  | { kind: "failed"; message: string };

export function emptyCounts(): PlaybackCounts {
  return { snapshots: 0, updates: 0, ignored: 0, refused: [], revision: null };
}

function eventName(block: string): string | null {
  const line = block.split("\n").find((entry) => entry.startsWith("event:"));
  return line ? line.slice(6).trim() : null;
}

function count(counts: PlaybackCounts, kind: "snapshots" | "updates", result: SurfaceStreamResult): PlaybackCounts {
  if (result.status === "applied") return { ...counts, [kind]: counts[kind] + 1, revision: result.revision };
  if (result.status === "ignored") return { ...counts, ignored: counts.ignored + 1 };
  return { ...counts, refused: [...counts.refused, result.reason] };
}

/**
 * Replaces unfinished Aegis script blocks with their fallback text when a streaming play is
 * stopped early, without changing `/runtimeState/answerState` so interactive controls stay locked.
 */
export function settleStoppedAegisBlocks(stream: SurfaceStream): boolean {
  const state = stream.getState();
  const revision = stream.getRevision();
  if (!state || !state.surfaceId || revision === null) return false;
  const runtime = isRecord(state.dataModel) ? state.dataModel.runtimeState : undefined;
  if (!isRecord(runtime) || runtime.answerState !== "streaming") return false;
  const replacements: Record<string, unknown>[] = [];
  for (const component of Object.values(state.components)) {
    if (component.component !== "LPAegisBlock_Default" && component.component !== "lp.aegis-block") continue;
    const fallback = isRecord(component.fallback) && typeof component.fallback.text === "string"
      ? component.fallback.text
      : isRecord(component.artifact) && isRecord(component.artifact.fallback) && typeof component.artifact.fallback.text === "string"
        ? component.artifact.fallback.text
        : "Interactive block unavailable.";
    replacements.push({
      id: component.id,
      component: "LPRichText_Default",
      role: "body",
      tone: "muted",
      content: [{ text: fallback }],
    });
  }
  if (replacements.length === 0) return false;
  const result = stream.update({
    contract_version: "1.0",
    surface_id: state.surfaceId,
    base_revision: revision,
    revision: revision + 1,
    messages: [
      {
        version: "v1.0",
        updateComponents: {
          surfaceId: state.surfaceId,
          components: replacements,
        },
      },
    ],
  });
  return result.status === "applied";
}

/** Extracts compiled `<script-block>` assets (`asset_key -> content_base64`) from a snapshot artifact. */
export function extractSnapshotScripts(payload: unknown): Record<string, string> {
  if (!isRecord(payload) || !Array.isArray(payload.scripts)) return {};
  const scripts: Record<string, string> = {};
  for (const entry of payload.scripts) {
    if (isRecord(entry) && typeof entry.asset_key === "string" && typeof entry.content_base64 === "string") {
      scripts[entry.asset_key] = entry.content_base64;
    }
  }
  return scripts;
}

/** Fetches the live LP-MDX authoring guide from the Playground service (which reads it from Cloud). */
export async function fetchAuthoringGuide(
  t: (english: string, chinese: string) => string,
  signal: AbortSignal,
  fetcher: typeof fetch = (input, init) => window.fetch(input, init),
): Promise<AuthoringGuideResult> {
  let response: Response;
  try {
    response = await fetcher(`${apiBaseUrl}${answerGuidePath}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return {
      kind: "failed",
      message: t("The Playground could not reach the answer service.", "Playground 连不上回答服务。"),
    };
  }
  const raw = await response.text().catch(() => "");
  if (!response.ok) {
    return { kind: "failed", message: serviceFailureText(readHttpFailure(response.status, raw), t) };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = null;
  }
  if (
    !isRecord(payload)
    || payload.format !== "lp-mdx"
    || typeof payload.guide !== "string"
    || !payload.guide
    || typeof payload.sha256 !== "string"
  ) {
    return {
      kind: "failed",
      message: t("The authoring guide could not be loaded.", "无法读取写法说明。"),
    };
  }
  return { kind: "ok", format: "lp-mdx", guide: payload.guide, sha256: payload.sha256 };
}

/**
 * Plays `answer` through the Playground service, which acts as the Host: it writes the answer
 * at a model's pace, compiles it with the SDK, and sends the first artifact (and any artifact
 * carrying a new script-block program) as a snapshot and every later one as a `SurfaceUpdate`.
 * Each goes straight into `stream`, as an app would apply it.
 */
export async function playAnswer(
  body: PlayAnswerRequest,
  stream: SurfaceStream,
  onCounts: (counts: PlaybackCounts) => void,
  t: (english: string, chinese: string) => string,
  signal: AbortSignal,
  fetcher: typeof fetch = (input, init) => window.fetch(input, init),
  onScripts?: (scripts: Record<string, string>) => void,
): Promise<PlaybackOutcome> {
  let response: Response;
  try {
    response = await fetcher(`${apiBaseUrl}${answerStreamPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return { kind: "failed", message: t("The Playground could not reach the answer service.", "Playground 连不上回答服务。") };
  }
  if (!response.ok || !response.body) {
    const raw = await response.text().catch(() => "");
    return { kind: "failed", message: serviceFailureText(readHttpFailure(response.status, raw), t) };
  }
  let counts = emptyCounts();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (error) {
      if (signal.aborted) throw error;
      onCounts(counts);
      return { kind: "failed", message: t("The answer stream ended before the answer was done.", "回答还没完成，连接就断了。") };
    }
    signal.throwIfAborted();
    buffer += decoder.decode(chunk.value, { stream: !chunk.done });
    const parsed = sseBlocks(buffer, chunk.done);
    buffer = parsed.rest;
    for (const block of parsed.blocks) {
      const name = eventName(block);
      const data = sseData(block);
      if (name === "snapshot") {
        const scripts = extractSnapshotScripts(data);
        if (onScripts && Object.keys(scripts).length > 0) onScripts(scripts);
        counts = count(counts, "snapshots", stream.snapshot(data));
      } else if (name === "update") counts = count(counts, "updates", stream.update(data));
      else if (name === "done" && isRecord(data) && typeof data.revision === "number") {
        onCounts(counts);
        return { kind: "done", revision: data.revision };
      } else if (name === "error") {
        onCounts(counts);
        const message = isRecord(data) && typeof data.message === "string" ? data.message : "";
        return { kind: "failed", message: message || t("The answer could not be compiled.", "这段回答没能编译。") };
      }
      onCounts(counts);
    }
    if (chunk.done) {
      return { kind: "failed", message: t("The answer stream ended before the answer was done.", "回答还没完成，连接就断了。") };
    }
  }
}
