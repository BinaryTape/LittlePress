import type { GenerationError } from "@littlepress/ui-foundation-contracts/contracts";

export type ServiceStreamFailure =
  | { kind: "unreachable" }
  | { kind: "http"; status: number; error: GenerationError | null; text: string }
  | { kind: "failed"; error: GenerationError }
  | { kind: "cancelled"; detail: string | null }
  | { kind: "stream_ended" };

export function serviceRequestId(prefix: "widget" | "report", randomUUID = () => crypto.randomUUID()): string {
  return `req_${prefix}_${randomUUID().replace(/-/g, "")}`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readGenerationError(value: unknown): GenerationError | null {
  if (!isRecord(value) || typeof value.code !== "string" || typeof value.message !== "string" || typeof value.retryable !== "boolean") return null;
  return value as GenerationError;
}

export function readHttpFailure(status: number, raw: string): ServiceStreamFailure {
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { payload = null; }
  let error = isRecord(payload) ? readGenerationError(payload.error) : null;
  // The local relay validates the formal body before Cloud's error formatter runs.
  if (!error && status === 422 && isRecord(payload) && Array.isArray(payload.detail)
    && payload.detail.some((item) => isRecord(item) && item.type === "missing_material")) {
    error = { code: "validation", message: "An existing answer or data is required.", retryable: false,
      details: [{ code: "missing_material", path: "body", message: "answer or data must contain material" }] };
  }
  return { kind: "http", status, error, text: error ? "" : raw.slice(0, 500) };
}

export function sseBlocks(buffer: string, done = false): { blocks: string[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const chunks = (done ? `${normalized}\n\n` : normalized).split("\n\n");
  return { blocks: chunks.slice(0, -1), rest: chunks[chunks.length - 1] ?? "" };
}

export function sseData(block: string): unknown {
  const raw = block
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function serviceFailureText(failure: ServiceStreamFailure, t: (english: string, chinese: string) => string = (english) => english): string {
  if (serviceFailureHasDetailCode(failure, "missing_material")) return t(
    "Add an existing answer or JSON data before generating. A question alone is not enough. You can also choose a preset with materials.",
    "请先补充已有答案或 JSON 数据，再生成。只有问题还不够，也可以选择带材料的预设。",
  );
  const code = serviceFailureCode(failure);
  // The key is the one thing the page can point at: a run refused for its key used to read like
  // any other failure, and the developer had no way back to the key from here.
  if (code === "auth") return t(
    "The provider refused this model's API key. Check it in Settings → Model keys, or choose another model.",
    "服务商拒绝了这个模型的 API key。到「设置 → 模型 key」检查这个 key，或者换一个模型。",
  );
  if (code === "quota") return t(
    "This model's key has no quota left. Add credit, or choose another provider's model in Settings → Model keys.",
    "这个模型的 key 额度用完了。请充值，或在「设置 → 模型 key」换一家服务商的模型。",
  );
  switch (failure.kind) {
    case "unreachable": return "The Playground could not reach the generation service.";
    case "stream_ended": return "The generation stream ended before a final result arrived.";
    case "cancelled": return failure.detail || "The generation was cancelled.";
    case "failed": return failure.error.message;
    case "http": return failure.error?.message || failure.text || `The generation service returned HTTP ${failure.status}.`;
  }
}

export function serviceFailureHasDetailCode(failure: ServiceStreamFailure, code: string): boolean {
  const error = failure.kind === "http" ? failure.error : failure.kind === "failed" ? failure.error : null;
  return Boolean(error?.details?.some((detail) => detail.code === code));
}

/** The contract's error code for a failed run ("auth", "quota", …), when it carried one. */
export function serviceFailureCode(failure: ServiceStreamFailure): string | null {
  const error = failure.kind === "http" ? failure.error : failure.kind === "failed" ? failure.error : null;
  return typeof error?.code === "string" ? error.code : null;
}

/** Whether a failure is about the key itself, so the page can offer the way to fix it. */
export function serviceFailureNeedsKey(failure: ServiceStreamFailure): boolean {
  const code = serviceFailureCode(failure);
  return code === "auth" || code === "quota";
}
