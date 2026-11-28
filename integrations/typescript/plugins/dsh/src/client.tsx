import type { Context } from "@deepseek-ai/cordis";
import type { ToolCallViewProps } from "@deepseek-ai/dsh-client-ui-tool/client";
import { Component, useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { rendererStylePacks } from "@littlepress/renderer-web";
import {
  rendererPrintMetadata,
  rendererRegistry,
  Surface,
} from "@littlepress/renderer-web/internal/dsh";
import rendererCss from "@littlepress/renderer-web/styles.css";
import { readWidgetArtifact } from "./artifact.js";
import type { PropsLocale, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import type { ConversationNodeDefinition } from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-chat/client";
import { isPresentationSource } from "./presentation-contract.js";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import { installConnectionSettings } from "./settings-client.js";
import { installInteractiveAnswers } from "./answer-client.js";

const messages = {
  en: {
    preparing: "Preparing card…", compiling: "Generating card…", card: "LittlePress card",
    failed: "Card generation failed.", toolUnavailable: "LittlePress · Saved card unavailable.",
    noCard: "A card was not generated. The original answer is shown below.",
    unsupported: "This saved card format is no longer supported.",
    unsupportedWithAnswer: "This saved card format is no longer supported. The original answer is shown below.",
    displayFailed: "LittlePress could not display this card.",
    displayFailedWithAnswer: "LittlePress could not display this card. The original answer is shown below.",
  },
  zh: {
    preparing: "正在准备卡片…", compiling: "正在生成卡片…", card: "LittlePress 卡片",
    failed: "卡片生成失败。", toolUnavailable: "LittlePress · 这张已保存的卡片无法显示。",
    noCard: "未生成卡片，原始回答如下。",
    unsupported: "不再支持这份已保存卡片的格式。",
    unsupportedWithAnswer: "不再支持这份已保存卡片的格式。原始回答如下。",
    displayFailed: "LittlePress 无法显示这张卡片。",
    displayFailedWithAnswer: "LittlePress 无法显示这张卡片。原始回答如下。",
  },
};
declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface LocaleNamespaceMap { "littlepress-widget": keyof typeof messages.en }
}

export const inject = ["slots", "locale", "uiConversation"];

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readWidget(meta: unknown) {
  if (!record(meta) || !record(meta.littlepress) || meta.littlepress.version !== 1) throw new Error("Card metadata is missing or uses an unsupported version.");
  return readWidgetArtifact(meta.littlepress.artifact);
}

class CardBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function Card({ state }: { state: ReturnType<typeof readWidget> }) {
  const [root, setRoot] = useState<ShadowRoot | null>(null);
  const attach = useCallback((element: HTMLDivElement | null) => {
    if (element) setRoot(element.shadowRoot ?? element.attachShadow({ mode: "open" }));
  }, []);
  return <div ref={attach} style={{ minWidth: 0, width: "100%" }}>
    {root && createPortal(<>
      <style>{`:host{display:block;min-width:0;width:100%;font-family:system-ui,sans-serif}*{box-sizing:border-box}${rendererCss}`}</style>
      <Surface state={state} layout="flow" frame="card" registry={rendererRegistry} stylePacks={rendererStylePacks} componentMetadata={rendererPrintMetadata} />
    </>, root)}
  </div>;
}

function contentText(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value.filter(record).map((part) => typeof part.text === "string" ? part.text : "").filter(Boolean).join("\n");
}

export function WidgetView(props: ToolCallViewProps & PropsLocale<"littlepress-widget">) {
  if (props.phase !== "result") return <p role="status">LittlePress · {props.t(props.phase === "preparing" ? "preparing" : "compiling")}</p>;
  const block = props.block;
  const text = contentText(block.content);
  const guide = record(block.meta) && record(block.meta.littlepress) && block.meta.littlepress.kind === "guide";
  if (guide) return null;
  if (block.isError) return <div role="alert"><strong>LittlePress</strong><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text || props.t("failed")}</pre></div>;
  let state: ReturnType<typeof readWidget>;
  try {
    state = readWidget(block.meta);
  } catch {
    return <p>{props.t("toolUnavailable")}</p>;
  }
  return <section aria-label={props.t("card")} style={{ minWidth: 0, width: "100%", paddingBlock: 8 }}>
    <CardBoundary key={props.callId} fallback={<p>{props.t("toolUnavailable")}</p>}><Card state={state} /></CardBoundary>
  </section>;
}

type TurnWidget = { turn: number; questionId: string; originalAnswer: string; meta: unknown };
declare module "@deepseek-ai/dsh-client-ui-conversation/client" {
  interface ConversationTurnDataMap { littlepress: TurnWidget }
}

function readTurnWidget(event: unknown): TurnWidget | null {
  if (!record(event) || !record(event.data)) return null;
  const data = event.data;
  if (event.type === "user/message" && isPresentationSource(data.source)) {
    return { turn: data.source.turn, questionId: data.source.questionId, originalAnswer: data.source.originalAnswer, meta: null };
  }
  if (event.type === "tool/result" && typeof data.turn === "number" && record(data.meta) && record(data.meta.littlepress) && data.meta.littlepress.kind !== "guide") {
    return { turn: data.turn, questionId: typeof data.meta.littlepress.questionId === "string" ? data.meta.littlepress.questionId : "", originalAnswer: "", meta: data.meta };
  }
  return null;
}

const turnWidgetDefinition: ConversationNodeDefinition = {
  kind: "littlepress",
  match(event) {
    const value = readTurnWidget(event);
    return value ? { id: String(value.turn), role: "start" } : null;
  },
  start(_context, match) { return readTurnWidget(match.event); },
  update({ state }, match) {
    const next = readTurnWidget(match.event);
    if (!next) return state;
    if (next.meta && record(state)) return { ...next, questionId: next.questionId || state.questionId, originalAnswer: !next.questionId || next.questionId === state.questionId ? state.originalAnswer : "" };
    return next;
  },
  buildLocationData({ state }, scope) {
    if (scope !== "turn" || !record(state) || typeof state.turn !== "number") return null;
    return { kind: "turn", turn: state.turn, key: "littlepress", value: state as TurnWidget };
  },
};

export function TurnCard(props: PropsRuntime<"conversation.chat.turnTail"> & PropsLocale<"littlepress-widget">) {
  const source = props.turn.data.source("littlepress");
  const value = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
  const nodes = props.useChat((snapshot) => snapshot.nodes);
  const steeringSource = nodes.turnDataSource(props.turn.turn, "steering");
  const steering = useSyncExternalStore(steeringSource.subscribe, steeringSource.getSnapshot, steeringSource.getSnapshot);
  const latestQuestion = steering.at(-1);
  if (!value || (latestQuestion && latestQuestion.messageId !== value.questionId)) return null;
  const failure = (message: "noCard" | "unsupported" | "unsupportedWithAnswer" | "displayFailed" | "displayFailedWithAnswer") => <>
    <p role="alert">{props.t(message)}</p>
    {value.originalAnswer ? <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{value.originalAnswer}</p> : null}
  </>;
  if (!value.meta) return failure("noCard");
  const envelope = record(value.meta) && record(value.meta.littlepress) ? value.meta.littlepress : null;
  let state: ReturnType<typeof readWidget>;
  try {
    state = readWidget(value.meta);
  } catch {
    return failure(value.originalAnswer ? "unsupportedWithAnswer" : "unsupported");
  }
  const cardId = envelope && record(envelope.artifact) && typeof envelope.artifact.artifact_id === "string" ? envelope.artifact.artifact_id : value.questionId || value.turn;
  return <section aria-label={props.t("card")} style={{ minWidth: 0, width: "100%", paddingBlock: 12 }}>
    <CardBoundary key={cardId} fallback={failure(value.originalAnswer ? "displayFailedWithAnswer" : "displayFailed")}><Card state={state} /></CardBoundary>
  </section>;
}

export function apply(ctx: Context) {
  installConnectionSettings(ctx);
  installInteractiveAnswers(ctx);
  ctx.effect(() => ctx.locale.register("littlepress-widget", messages));
  ctx.effect(() => ctx.uiConversation.events.register(turnWidgetDefinition));
  ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({ name: "tool.call.toolview", key: "littlepress_widget", locale: "littlepress-widget" }, WidgetView));
  ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({ name: "conversation.chat.turnTail", id: "littlepress-widget", locale: "littlepress-widget" }, TurnCard));
}
