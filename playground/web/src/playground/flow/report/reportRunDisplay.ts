import type { RequestProblem } from "./reportRequest.ts";

/** A saved legacy run as the Report page displays it. */
export type RunSummary = {
  runId: string | null;
  method: string | null;
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
  repairCount: number | null;
  repairError: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  costUsd: number | null;
  totalMs: number | null;
  calls: Array<{ kind: string; rawText: string; elapsedMs: number | null }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const text = (value: unknown): string | null => typeof value === "string" ? value : null;
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** Read old preset run details defensively. New formal results contain only public IDs. */
export function readRunSummary(value: unknown): RunSummary | null {
  if (!isRecord(value)) return null;
  const usage = isRecord(value.usage) ? value.usage : {};
  const timings = isRecord(value.timings_ms) ? value.timings_ms : {};
  const calls = Array.isArray(value.calls) ? value.calls.filter(isRecord) : [];
  return {
    runId: text(value.run_id),
    method: text(value.method),
    provider: text(value.provider),
    model: text(value.model),
    promptVersion: text(value.prompt_version),
    repairCount: count(value.repair_count),
    repairError: text(value.repair_error),
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
    reasoningTokens: count(usage.reasoning_tokens),
    costUsd: count(value.cost_usd),
    totalMs: count(timings.total),
    calls: calls.map((call) => ({
      kind: text(call.kind) ?? "call",
      rawText: text(call.raw_text) ?? "",
      elapsedMs: count(call.elapsed_ms),
    })),
  };
}

/** Failures the formal-only Report composer can create locally. */
export type GenerateFailure =
  | { kind: "input_invalid"; problems: RequestProblem[]; pasted: true }
  | { kind: "question_empty" }
  | { kind: "unexpected"; message: string };

export type FailureStep = "input" | "page";

export function failureStep(failure: GenerateFailure): FailureStep {
  return failure.kind === "unexpected" ? "page" : "input";
}
