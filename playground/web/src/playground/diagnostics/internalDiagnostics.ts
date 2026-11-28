export type DiagnosticStage = {
  sequence: number;
  stage: string;
  attempt: number | null;
  outcome: "started" | "success" | "failed" | "partial" | "cancelled";
  elapsed_ms: number | null;
  raw_text: string | null;
  lpml: string | null;
  validation: Record<string, unknown> | null;
  qa: Record<string, unknown> | null;
  publish_policy: Record<string, unknown> | null;
  timings_ms: Record<string, number> | null;
  auxiliary_run_id: string | null;
  check_error: string | null;
  error_code: string | null;
};

export type InternalDiagnosticRecord = {
  schema_version: 1;
  run_id: string;
  run_status: string;
  availability: "available" | "unavailable" | "expired";
  collection_status: "collecting" | "complete" | "incomplete" | "unavailable";
  expires_at: string | null;
  truncated: boolean;
  stages: DiagnosticStage[];
  usage: Record<string, unknown> | null;
};

export class DiagnosticReadError extends Error {
  readonly kind: "not_found" | "unavailable" | "invalid";
  constructor(kind: "not_found" | "unavailable" | "invalid") {
    super(kind);
    this.kind = kind;
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function readDiagnosticRecord(value: unknown, runId: string): InternalDiagnosticRecord {
  if (!record(value) || value.schema_version !== 1 || value.run_id !== runId
    || typeof value.run_status !== "string" || typeof value.truncated !== "boolean"
    || (value.expires_at !== null && typeof value.expires_at !== "string")
    || (value.usage !== null && !record(value.usage))
    || !["available", "unavailable", "expired"].includes(String(value.availability))
    || !["collecting", "complete", "incomplete", "unavailable"].includes(String(value.collection_status))
    || !Array.isArray(value.stages) || value.stages.length > 64) {
    throw new DiagnosticReadError("invalid");
  }
  for (const stage of value.stages) {
    if (!record(stage) || !Number.isInteger(stage.sequence) || Number(stage.sequence) < 1 || typeof stage.stage !== "string"
      || (stage.attempt !== null && (!Number.isInteger(stage.attempt) || Number(stage.attempt) < 1))
      || (stage.elapsed_ms !== null && (typeof stage.elapsed_ms !== "number" || !Number.isFinite(stage.elapsed_ms) || stage.elapsed_ms < 0))
      || !["started", "success", "failed", "partial", "cancelled"].includes(String(stage.outcome))) {
      throw new DiagnosticReadError("invalid");
    }
    for (const field of ["raw_text", "lpml", "auxiliary_run_id", "check_error", "error_code"] as const) {
      if (stage[field] !== null && typeof stage[field] !== "string") throw new DiagnosticReadError("invalid");
    }
    for (const field of ["validation", "qa", "publish_policy", "timings_ms"] as const) {
      if (stage[field] !== null && !record(stage[field])) throw new DiagnosticReadError("invalid");
    }
    if (stage.timings_ms !== null && Object.values(stage.timings_ms as Record<string, unknown>).some(
      (duration) => typeof duration !== "number" || !Number.isFinite(duration) || duration < 0,
    )) throw new DiagnosticReadError("invalid");
  }
  return value as InternalDiagnosticRecord;
}

// "same-origin": the studio token cookie, when the page has one, must reach the Playground service,
// which refuses every /api request without the token. Its relay sends the same token upstream and
// nothing of the browser's.
export async function internalDiagnosticsEnabled(fetcher: typeof fetch, signal?: AbortSignal): Promise<boolean> {
  const response = await fetcher("/api/internal/diagnostics/capabilities", {
    signal, cache: "no-store", credentials: "same-origin", redirect: "error",
  });
  if (!response.ok) return false;
  const value: unknown = await response.json();
  return record(value) && value.enabled === true;
}

export async function readInternalDiagnostics(
  runId: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<InternalDiagnosticRecord> {
  const response = await fetcher(`/api/internal/diagnostics/runs/${encodeURIComponent(runId)}`, {
    headers: { Accept: "application/json" },
    signal, cache: "no-store", credentials: "same-origin", redirect: "error",
  });
  if (response.status === 404 || response.status === 401 || response.status === 403) {
    throw new DiagnosticReadError("not_found");
  }
  if (!response.ok) throw new DiagnosticReadError("unavailable");
  return readDiagnosticRecord(await response.json() as unknown, runId);
}
