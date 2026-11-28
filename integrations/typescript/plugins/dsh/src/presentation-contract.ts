import type { ContextFormed } from "@deepseek-ai/dsh-llm";

export const PRESENTATION_SOURCE = "littlepress-presentation";
export const WIDGET_TOOL_NAME = "littlepress_widget";

export type PresentationSource = {
  kind: typeof PRESENTATION_SOURCE;
  version: 1;
  turn: number;
  questionId: string;
  originalAnswer: string;
} & ContextFormed;

declare module "@deepseek-ai/dsh-llm" {
  interface MessageSourceMap {
    "littlepress-presentation": PresentationSource;
  }
}

export function isPresentationSource(value: unknown): value is PresentationSource {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const source = value as Record<string, unknown>;
  return source.kind === PRESENTATION_SOURCE && source.version === 1
    && Number.isSafeInteger(source.turn) && typeof source.questionId === "string"
    && typeof source.originalAnswer === "string";
}
