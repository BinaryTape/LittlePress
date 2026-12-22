// The Playground service's live-assistant API: a conversation (session), the text agent behind
// it, the programs it has written, and the stream of events back to this page. Same origin as
// the page, so the sign-in cookie travels with every call.

import type { VoiceProvider, VoiceToken } from "./voice/types";

export const LIVE_BASE = "/api/aegis/live";

/** A scenario: who the user is and what the agent knows, kept as files on the service. */
export interface LiveProfile {
  id: string;
  name: string;
  description?: string;
  starters?: string[];
  large?: boolean;
  has_local?: boolean;
}

/** A value of the running program that may be changed from outside it (by voice, without regenerating). */
export interface UiInput {
  name: string;
  type: "number" | "string" | "boolean" | "enum";
  description?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: unknown[];
  value?: unknown;
}

export type LiveEvent =
  | { type: "say"; text: string; job_id?: string }
  | { type: "transcript"; role: string; text: string; follow_up?: boolean }
  // `base` and `version`: a new version of program `base`, changed instead of written anew.
  | { type: "ui"; job_id: string; status: "started"; title?: string; request?: string; base?: string; version?: number }
  // What the job is doing now (`write`, `revise`, `check`, `fix`, ...), since when, and the tokens written so far.
  | { type: "ui"; job_id: string; status: "progress"; step: string; ms: number; output_tokens?: number }
  | {
    type: "ui"; job_id: string; status: "ready"; title?: string; usage?: string[]; inputs?: UiInput[];
    version?: number; base?: string; changes?: string[]; output_tokens?: number; timing?: { step: string; ms: number }[];
  }
  | { type: "ui"; job_id: string; status: "failed"; reason?: string; timing?: { step: string; ms: number }[] }
  // The agent set an adjustable input of program `job_id` (asked in words, not by voice).
  | { type: "set"; job_id: string; name: string; value: unknown };

/**
 * A refused call. `status` 429 with `code` "busy": too many requests of this conversation are
 * still waiting for an answer; with "call_too_long": the voice call reached its time limit.
 */
export class LiveError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
    this.name = "LiveError";
  }
}

async function answer<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let detail = `${response.status}`, code: string | undefined;
    try {
      const body = await response.json() as { detail?: unknown; code?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
      // The reason is `detail.code` (how the service refuses) or `code` at the top.
      const told = body.detail !== null && typeof body.detail === "object" ? (body.detail as { code?: unknown }).code : body.code;
      if (typeof told === "string") code = told;
    } catch { /* not JSON */ }
    throw new LiveError(response.status, detail, code);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export async function livePost<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return answer<T>(await fetch(`${LIVE_BASE}${path}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  }));
}

export async function liveGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  return answer<T>(await fetch(`${LIVE_BASE}${path}`, { credentials: "same-origin", signal }));
}

export const listProfiles = (signal?: AbortSignal, lang?: "en" | "zh") =>
  liveGet<{ default?: string; profiles?: LiveProfile[] }>(lang ? `/profiles?lang=${encodeURIComponent(lang)}` : "/profiles", signal);

/** How much the model thinks before writing a screen, sent as `reasoning_effort`; null: the endpoint's own setting. */
export type Thinking = "none" | "low" | "high" | null;

export const setThinking = (session: string, thinking: Thinking) =>
  livePost<{ thinking?: Thinking }>("/session/thinking", { session, thinking });

export const startSession = (body: { profile?: string; local?: boolean; web?: boolean; search?: boolean; language?: "en" | "zh"; thinking?: Thinking }) =>
  livePost<{ session: string; profile?: string; search?: boolean; web?: boolean; local?: boolean }>("/session", body);

export const setSources = (session: string, sources: { local: boolean; web: boolean }) =>
  livePost<{ local?: boolean; web?: boolean }>("/session/sources", { session, ...sources });

export const readKnowledge = (session: string) =>
  liveGet<{ text?: string }>(`/session/knowledge?session=${encodeURIComponent(session)}`);

export const saveKnowledge = (session: string, text: string) =>
  livePost<{ paragraphs?: number }>("/session/knowledge", { session, text });

/** Hands a request to the text agent. It answers at once; results arrive as events. */
export const sendTurn = (session: string, callId: string, request: string, transcript?: string, sceneScripts = false) =>
  livePost<{ job_id: string }>("/turn", { session, call_id: callId, request, ...(transcript ? { transcript } : {}), scene_scripts: sceneScripts });

export const sendUiEvent = (session: string, jobId: string, kind: "report" | "output" | "action" | "set", name: string, data: unknown) =>
  livePost<void>("/ui-event", { session, job_id: jobId, kind, name, data: data ?? null });

export const voiceToken = (session: string, provider: VoiceProvider, resume?: string) =>
  livePost<VoiceToken>("/voice-token", { session, provider, ...(resume ? { resume } : {}) });

export const artifactUrl = (session: string, jobId: string) =>
  `${LIVE_BASE}/artifacts/${encodeURIComponent(jobId)}?session=${encodeURIComponent(session)}`;

/**
 * The event stream of one conversation. Returns the function that closes it. The service sends
 * an event only to the streams that are open at that moment, so `onOpen` tells the page when a
 * request can be sent without missing its answer.
 *
 * After a dropped connection the browser connects again by itself. When the service answers
 * that with an error instead (the conversation is gone, the site is being restarted), the
 * browser gives up for good and the caller decides whether to try again.
 */
export function openEvents(session: string, onEvent: (event: LiveEvent) => void, onOpen?: () => void, onDisconnect?: (closed: boolean) => void): () => void {
  const stream = new EventSource(`${LIVE_BASE}/events?session=${encodeURIComponent(session)}`);
  stream.onopen = () => onOpen?.();
  stream.onmessage = (message) => {
    try { onEvent(JSON.parse(message.data) as LiveEvent); } catch { /* a malformed event is skipped */ }
  };
  stream.onerror = () => { onDisconnect?.(stream.readyState === EventSource.CLOSED); };
  return () => stream.close();
}
