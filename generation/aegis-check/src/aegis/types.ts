import { createHash } from "node:crypto";
import type { AegisArtifact } from "@littlepress/ui-foundation-contracts/aegis";

export type AegisCheckPhase = "source" | "parse" | "policy" | "contract" | "engine";
export interface AegisCheckDiagnostic {
  phase: AegisCheckPhase;
  code: string;
  /** One-based original-source line and UTF-16 column. Whole-source records use 1:1. */
  line: number;
  column: number;
  message: string;
  hint?: string;
  path?: string;
}
export const AEGIS_TARGET = Object.freeze({ runtimeId: "aegis-quickjs-2d", runtimeVersion: "1.0.0", bridgeVersion: 1, sourceType: "script" });
export type AegisExecutionTarget = typeof AEGIS_TARGET;
export type AegisCheckArtifact = Pick<AegisArtifact, "inputs" | "outputs" | "required_actions" | "client_effects">;
export interface AegisCheckRequest { source: string; target: AegisExecutionTarget; artifact?: AegisCheckArtifact }
export type AegisCheckStage = "source" | "parse" | "ast" | "rules" | "engineLoad" | "compile";
export interface AegisCheckOptions {
  artifact?: AegisCheckArtifact; target?: AegisExecutionTarget;
  /** Internal progress is emitted before entering potentially blocking native code. */
  onProgress?: (progress: { timings: AegisCheckResult["timings"]; stage: AegisCheckStage }) => void;
}
export interface AegisCheckResult {
  status: "ok" | "invalid" | "unchecked";
  /** SHA-256 of UTF-8 bytes; null when source cannot be admitted as UTF-8 within budget. */
  sourceHash: string | null;
  sourceBytes: number | null;
  target: AegisExecutionTarget;
  diagnostics: AegisCheckDiagnostic[];
  checked: AegisCheckDiagnostic[];
  unchecked: AegisCheckDiagnostic[];
  interruptedStage?: AegisCheckStage;
  timings: {
    /** Unvisited stages remain null, never zero-as-pass. */
    sourceMs: number | null; parseMs: number | null; astMs: number | null;
    rulesMs: number | null; engineLoadMs: number | null; compileMs: number | null; totalMs: number;
    /** Parts of compileMs; disposal is included in both disposeMs and compileMs. */
    runtimeMs: number | null; contextMs: number | null; evalMs: number | null; disposeMs: number | null;
  };
  transport?: { queueMs: number; processStartupMs: number; ipcMs: number | null; totalMs: number;
    workerPid?: number; workerRssBytes?: number; workerPeakRssBytes?: number; workerMetricStage?: string; processes?: number };
}
/** Internal child observations, not an OS-wide simultaneous RSS measurement. */
export interface AegisWorkerMetrics { pid: number; rssBytes: number; peakRssBytes: number; stage: string }
/** Same fixed 1 MiB admission limit as AegisArtifact.source. */
export const AEGIS_CHECK_SOURCE_BYTES = 1_048_576;
export function sourceIdentity(source: string, validatedBytes?: number): { sourceHash: string | null; sourceBytes: number | null } {
  // The fast path is internal and only used after Unicode/byte admission succeeded.
  if (validatedBytes === undefined && (source.length > AEGIS_CHECK_SOURCE_BYTES || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(source))) return { sourceHash: null, sourceBytes: null };
  const bytes = validatedBytes ?? Buffer.byteLength(source, "utf8");
  return { sourceHash: bytes <= AEGIS_CHECK_SOURCE_BYTES ? createHash("sha256").update(source, "utf8").digest("hex") : null, sourceBytes: bytes };
}
export function incomplete(request: AegisCheckRequest, code: string, message: string): AegisCheckResult {
  return { status: "unchecked", ...sourceIdentity(request.source), target: request.target,
    diagnostics: [], checked: [], unchecked: [{ phase: "source", code, line: 1, column: 1, message }],
    timings: { sourceMs: null, parseMs: null, astMs: null, rulesMs: null, engineLoadMs: null, compileMs: null, totalMs: 0,
      runtimeMs: null, contextMs: null, evalMs: null, disposeMs: null } };
}
