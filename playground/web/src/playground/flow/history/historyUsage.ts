/** The canonical UsageSummary the service reports for each run. */
export type HistoryUsage = {
  provider: string | null; model: string | null;
  input_tokens: number; output_tokens: number; reasoning_tokens: number | null;
  estimated_cost_usd: number; model_calls: number | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function readHistoryUsage(value: unknown): HistoryUsage | null {
  if (!isRecord(value)) return null;
  const text = (v: unknown): v is string | null => v === null || typeof v === "string";
  const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (!text(value.provider) || !text(value.model) || !number(value.input_tokens) || !number(value.output_tokens)
    || !number(value.estimated_cost_usd) || (value.reasoning_tokens != null && !number(value.reasoning_tokens))
    || (value.model_calls != null && !number(value.model_calls))) return null;
  return {
    provider: value.provider, model: value.model,
    input_tokens: value.input_tokens, output_tokens: value.output_tokens,
    reasoning_tokens: value.reasoning_tokens ?? null, estimated_cost_usd: value.estimated_cost_usd,
    model_calls: value.model_calls ?? null,
  };
}
