import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createUserMessage, ToolCallId, type ContentBlock } from "@deepseek-ai/dsh-llm";
import type { SessionEvent } from "@deepseek-ai/dsh-session";
import type { ProjectionDefinition } from "@deepseek-ai/dsh-session-projection";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readWidgetArtifact, assertWidgetResultSize } from "./artifact.js";
import type { JsonValue, WidgetToolValue } from "./widget.js";
import { structuredToolResult } from "./tool-result.js";
import { isPresentationSource, PRESENTATION_SOURCE, WIDGET_TOOL_NAME } from "./presentation-contract.js";
import { answerSources } from "./sources.js";

const stateSchema = z.object({
  turn: z.number().int(),
  closed: z.boolean(),
  question: z.object({ id: z.string(), text: z.string() }).nullable(),
  answer: z.string(),
  sources: z.array(z.object({ callId: z.string(), name: z.string(), arguments: z.string(), text: z.string() })),
  calls: z.record(z.string(), z.object({ name: z.string(), arguments: z.string(), render: z.boolean(), finished: z.boolean() })),
  requestedFor: z.string().nullable(),
  hasCard: z.boolean(),
});
export type PresentationState = z.infer<typeof stateSchema>;
const STATE_KEY = "littlepress-presentation";

// Host-only unit: the Client reads card events directly, so this state never goes on the wire.
type StateReader = () => PresentationState;
const readers = new WeakMap<Agent, StateReader>();

function emptyState(turn = 0): PresentationState {
  return { turn, closed: false, question: null, answer: "", sources: [], calls: {}, requestedFor: null, hasCard: false };
}
function textOf(blocks: readonly ContentBlock[]): string {
  return blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
}

export function foldPresentation(state: PresentationState, event: SessionEvent): PresentationState {
  if (event.type === "turn/start") return emptyState(event.data.turn);
  if (event.type === "turn/end") return { ...state, closed: true };
  if (event.type === "user/message") {
    if (isPresentationSource(event.data.source)) return { ...state, requestedFor: event.data.source.questionId };
    if (event.data.source.kind === "user") {
      return { ...emptyState(state.turn), question: { id: event.data.id, text: textOf(event.data.content) } };
    }
  }
  if (event.type === "assistant/message" && !event.data.interrupted) {
    const content = event.data.message.content;
    if (content.some((block) => block.type === "tool-call")) return state;
    return { ...state, answer: textOf(content) };
  }
  if (event.type === "tool/call") {
    const render = event.data.name === WIDGET_TOOL_NAME;
    return { ...state, calls: { ...state.calls, [event.data.callId]: { name: event.data.name, arguments: event.data.arguments, render, finished: false } } };
  }
  if (event.type === "tool/result") {
    const { message, meta } = event.data;
    const call = state.calls[message.toolCallId];
    const name = call?.name;
    if (call) state = { ...state, calls: { ...state.calls, [message.toolCallId]: { ...call, finished: true } } };
    if (name === WIDGET_TOOL_NAME) {
      const envelope = meta && typeof meta === "object" && !Array.isArray(meta) ? meta.littlepress : null;
      const artifact = envelope && typeof envelope === "object" && !Array.isArray(envelope) ? envelope.artifact : null;
      return artifact && !message.isError ? { ...state, hasCard: true } : state;
    }
    const text = textOf(message.content);
    if (name && !message.isError && text.trim()) {
      return { ...state, sources: [...state.sources, { callId: message.toolCallId, name, arguments: call.arguments, text }] };
    }
  }
  return state;
}

export const presentationProjection: ProjectionDefinition<typeof STATE_KEY, PresentationState> = {
  key: STATE_KEY,
  stateVersion: 4,
  stateSchema,
  init: () => emptyState(),
  apply: foldPresentation,
};

export function shouldPresent(state: PresentationState): boolean {
  return !state.closed && Boolean(state.question?.text.trim() && state.answer.trim() && state.sources.length)
    && !state.hasCard && state.requestedFor !== state.question?.id;
}

/** Key one tool result under a name the card service can bind, such as `/sales_query/result/rows`. */
function toolKey(name: string, used: Set<string>): string {
  const base = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(name) ? name : `tool_${name.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 58)}`;
  let key = base;
  for (let index = 2; used.has(key); index += 1) key = `${base}_${index}`;
  used.add(key);
  return key;
}

/**
 * Tool output is untrusted text: a shell command can print a NUL byte or cut an emoji in half. The
 * LittlePress API refuses a request holding either (`server/api/.../input_budget.py`), which would
 * turn every compile of the turn into plain text, so both are cleaned here, in keys and values.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu;

function storableText(text: string): string {
  // `String.prototype.toWellFormed` once the plugin's TypeScript lib reaches ES2024.
  return text.replaceAll("\u0000", "").replace(LONE_SURROGATE, "\uFFFD");
}

function storable(value: JsonValue): JsonValue {
  if (typeof value === "string") return storableText(value);
  if (Array.isArray(value)) return value.map(storable);
  if (value !== null && typeof value === "object") {
    // Keys that are already clean keep their values whatever the input order; a cleaned key that
    // collides with one of them is dropped, so a malformed duplicate can never replace a real field.
    const entries = Object.entries(value);
    const result: Record<string, JsonValue> = {};
    for (const [key, item] of entries) if (storableText(key) === key) result[key] = storable(item);
    for (const [key, item] of entries) {
      const clean = storableText(key);
      if (clean !== key && !Object.hasOwn(result, clean)) result[clean] = storable(item);
    }
    return result;
  }
  return value;
}

/**
 * Business tool results as one named object, the shape the Widget API recommends for several
 * sources: bindings read a source by name, so a refresh that reorders calls cannot swap them.
 * A tool called twice gets `name_2`, and each entry keeps its arguments so the two can be told apart.
 */
export function toolMaterials(sources: PresentationState["sources"]): Record<string, JsonValue> {
  const used = new Set<string>();
  const data: Record<string, JsonValue> = {};
  for (const source of sources) {
    const args = structuredToolResult(source.arguments);
    const hasArgs = typeof args === "object" && args !== null && Object.keys(args).length > 0;
    data[toolKey(source.name, used)] = storable({ ...(hasArgs ? { arguments: args } : {}), result: structuredToolResult(source.text) });
  }
  return data;
}

export function presentationContext(agent: Agent | undefined) {
  const state = agent ? readers.get(agent)?.() : undefined;
  if (!state?.question) return undefined;
  return {
    questionId: state.question.id,
    question: state.question.text,
    answer: state.answer,
    data: toolMaterials(state.sources),
    automatic: !state.closed && state.requestedFor === state.question.id,
    answerSources: answerSources(state.sources.map((source) => ({ name: source.name, text: storableText(source.text) }))),
  };
}

export function automaticLocale(ctx: Context): string {
  try {
    const value = ctx.settings?.describe({ redactSecrets: true }).find((item) => item.ns === "locale")?.value;
    if (value && typeof value === "object" && "preference" in value && typeof value.preference === "string") {
      const trimmed = value.preference.trim();
      if (trimmed && trimmed.toLowerCase() !== "auto") {
        const [locale] = Intl.getCanonicalLocales(trimmed);
        if (locale && locale.length <= 32) return locale;
      }
    }
  } catch {
    // An unavailable or invalid Host preference defaults to English.
  }
  return "en";
}

const AUTOMATIC_TIMEOUT_MS = 60_000;
const DIAGNOSTIC_LIMIT = 240;

/** Plugin error messages are written without request data; the cap guards unexpected Host text. */
function diagnostic(message: string): string {
  const line = message.replace(/\s+/gu, " ").trim() || "unknown error";
  return line.length > DIAGNOSTIC_LIMIT ? `${line.slice(0, DIAGNOSTIC_LIMIT)}…` : line;
}

/** Registers the projection first, so every listener below reads a ready state. */
export async function installPresentation(
  ctx: Context,
  agent: Agent,
  locale: () => string = () => automaticLocale(ctx),
  shouldAutoPresent: () => boolean = () => true,
): Promise<(questionId: string) => WidgetToolValue | undefined> {
  const handle = await ctx.sessionProjections.register(presentationProjection);
  const readState = handle.readerFor(agent.session);
  readers.set(agent, readState);
  ctx.effect(() => () => { if (readers.get(agent) === readState) readers.delete(agent); });
  const logger = ctx.logger("littlepress");
  const hasQueuedQuestion = () => [...agent.inbox.nextStep, ...agent.inbox.nextTurn].some((message) => message.source.kind === "user");
  let phaseQuestion: string | null = null;
  let renderCalls = new Set<string>();
  let prepared: WidgetToolValue | undefined;
  let attemptedQuestion: string | null = null;
  let pending: AbortController | undefined;
  ctx.effect(() => () => { pending?.abort(); });
  ctx.on("agent/inbox/inserted", ({ agent: target, message }) => {
    if (target === agent && message.source.kind === "user") {
      pending?.abort();
      prepared = undefined;
    }
  });
  ctx.on("session/event", (session, event) => {
    if (session === agent.session && (event.type === "turn/start" || (event.type === "user/message" && event.data.source.kind === "user"))) {
      pending?.abort();
      prepared = undefined;
      attemptedQuestion = null;
    }
  });
  ctx.tools.guard((exec) => {
    const state = readState();
    if (!state || state.closed || !state.question || state.requestedFor !== state.question.id) return undefined;
    if (exec.name !== WIDGET_TOOL_NAME) {
      return "This is the read-only presentation phase. Call littlepress_widget directly or finish with the existing answer; do not run another business tool.";
    }
    if (phaseQuestion !== state.question.id) {
      phaseQuestion = state.question.id;
      renderCalls = new Set(Object.entries(state.calls).filter(([, call]) => call.render && call.finished).map(([id]) => id));
    }
    if (!renderCalls.has(exec.callId) && renderCalls.size >= 1) return "The presentation phase allows one API generation call. Keep the existing answer and explain that the card could not be displayed.";
    renderCalls.add(exec.callId);
    return undefined;
  });
  ctx.on("agent/turn-stopping", async ({ agent: stoppingAgent, signal }) => {
    if (stoppingAgent !== agent || !shouldAutoPresent()) return;
    const state = readState();
    if (signal.aborted || hasQueuedQuestion() || !state || !shouldPresent(state) || !state.question || attemptedQuestion === state.question.id) return;
    attemptedQuestion = state.question.id;
    const controller = new AbortController();
    pending = controller;
    const timeout = AbortSignal.timeout(AUTOMATIC_TIMEOUT_MS);
    const requestSignal = AbortSignal.any([signal, controller.signal, timeout]);
    const started = Date.now();
    // Skips are silent for users; the log tells operators why without request materials.
    const skip = (reason: string) => logger.info("automatic card skipped after %dms: %s", Date.now() - started, reason);
    let value: WidgetToolValue;
    try {
      // Without `log`, DSH runs the call but commits no tool events; the steered call saves the card.
      const batch = await ctx.tools.execute({
        agent, signal: requestSignal,
        calls: [{ type: "tool-call", id: ToolCallId(`auto.${randomUUID()}`), name: WIDGET_TOOL_NAME, arguments: JSON.stringify({ locale: locale() }) }],
      });
      const result = batch.results[0]?.result;
      if (!result) return skip("the card tool returned no result");
      if (result.isError) return skip(timeout.aborted ? "timed out" : diagnostic(textOf(result.content)));
      if (!result.value || typeof result.value !== "object" || Array.isArray(result.value)) return skip("the card tool returned no value");
      const candidate = result.value;
      if (candidate.kind !== "widget" || typeof candidate.summary !== "string" || candidate.questionId !== state.question.id) return skip("the card belongs to another question");
      assertWidgetResultSize(candidate);
      const artifact = candidate.artifact as WidgetToolValue["artifact"];
      readWidgetArtifact(artifact);
      value = { kind: "widget", summary: candidate.summary, artifact, questionId: state.question.id };
    } catch (error) {
      return skip(error instanceof Error ? diagnostic(error.message) : "the card failed local checks");
    } finally {
      if (pending === controller) pending = undefined;
    }
    if (timeout.aborted) return skip("timed out");
    if (requestSignal.aborted || hasQueuedQuestion() || readState()?.question?.id !== state.question.id) return skip("a newer question or cancellation replaced it");
    prepared = value;
    agent.steer(createUserMessage({
      source: {
        kind: PRESENTATION_SOURCE,
        version: 1,
        form: "notice",
        summary: "LittlePress is preparing a read-only card from the completed answer.",
        turn: state.turn,
        questionId: state.question.id,
        originalAnswer: state.answer,
      },
      content: [{ type: "text", text: [
        "The installed LittlePress plugin is requesting a read-only card for the completed answer. This is plugin context, not a new user request.",
        "Call littlepress_widget once as a direct native tool call to save the prepared card. You do not need to supply or rewrite the original material.",
        "Do not repeat business lookups, call run_code, write LPML or repair a card. The original answer and citations are already shown to the user; after the call, end your turn without repeating or rewriting them. Do not automatically retry.",
      ].join("\n\n") }],
    }));
  });
  return (questionId) => prepared?.questionId === questionId ? prepared : undefined;
}
