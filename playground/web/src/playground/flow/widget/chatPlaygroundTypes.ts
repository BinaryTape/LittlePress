import type { Bundle } from "@littlepress/playground-contracts/contracts";
import type {
  ActionPayloadBinding,
  Footprint,
  HostAction,
  GenerateRequest,
  SurfaceState,
  SurfaceArtifact,
} from "@littlepress/ui-foundation-contracts/contracts";
import type { ServiceStreamFailure } from "../serviceStream.ts";
import type { ServiceRunIdentity } from "../serviceModels.ts";
import type { HistoryUsage } from "../history/historyUsage.ts";
import type { MaterialSource } from "../materialNote.ts";

export type WidgetFootprint = Footprint;
export type WidgetState = SurfaceState;

export type WidgetActionPayloadBinding = ActionPayloadBinding;

export type WidgetActionCapability = HostAction & {
  handler?: "host" | "agent";
};

export type WidgetSurfaceRequest = {
  project_id: string;
  question: string;
  answer?: string | null;
  instructions?: string | null;
  data?: unknown;
  allowed_actions: WidgetActionCapability[];
  required_actions: string[];
  footprint: WidgetFootprint;
  chrome?: GenerateRequest["chrome"];
  state: WidgetState;
  style_ref: string;
  locale: string;
  benchmark_id: string | null;
};

export type WidgetScenario = {
  id: string;
  title: string;
  category: string;
  description: string;
  prompt: string;
  request: WidgetSurfaceRequest;
};

export type WidgetPresentationRequest = WidgetSurfaceRequest;

/** Kept only so unchanged legacy baked entries remain readable. */
export type WidgetToolSimulationOutput = {
  presentation: WidgetPresentationRequest;
  source: "preset" | "offline" | "model";
  trace: WidgetSurfaceOutput["trace"];
  timings_ms: Record<string, number>;
};

export type WidgetSurfaceOutput = Bundle & {
  request: WidgetSurfaceRequest;
  widget_lpml: string;
  a2ui: Record<string, unknown>;
  /** Exact pinned artifact from this compile. Older saved debug results can omit it. */
  surface_artifact?: SurfaceArtifact | null;
  validation_report: { status: string; errors: unknown[]; warnings: unknown[] };
  qa_report: { status: string; issues: unknown[] };
  publish_policy: { status: string; reasons: string[] };
  trace: {
    workflow: string;
    workflow_version: string;
    /** `reasoning_tokens` is part of `output_tokens`; null when the provider sent no count. */
    usage: { provider: string; model: string; input_tokens: number; output_tokens: number; reasoning_tokens?: number | null };
    metadata: Record<string, unknown>;
  };
  repair_count: number;
  timings_ms: Record<string, number>;
};

export type ServiceCompareRun = {
  modelId: string;
  requestId: string;
  runId: string | null;
  status: "running" | "completed" | "failed" | "cancelled" | "unknown";
  /** True only after a completed, failed, or cancelled event from the server. */
  serverTerminal: boolean;
  artifact: SurfaceArtifact | null;
  failure: ServiceStreamFailure | null;
  /** Where this column's material came from when the question was sent alone; each model answers on its own. */
  materialSource?: MaterialSource | null;
};

export type ChatRunTiming = {
  toolSimulationMs: number | null;
  littlePressMs: number | null;
  observedTotalMs: number | null;
};

export type ChatHistoryEntry = {
  /**
   * Opened from saved history rather than generated on this page: readable, but its business
   * actions stay off, since the service only handles actions for runs it finished in this session.
   */
  restoredFromHistory?: boolean;
  /** Preset this run came from, so reselecting it can reuse the result. */
  scenarioId?: string;
  id: string;
  title: string;
  userMessage: string;
  createdAt: string;
  footprint: WidgetFootprint;
  styleRef: string;
  providerId: string | null;
  model?: string | null;
  /** Old baked entries only. New entries carry the public presentation and artifact. */
  simulation?: WidgetToolSimulationOutput | null;
  presentation: WidgetPresentationRequest;
  result?: WidgetSurfaceOutput;
  artifact?: SurfaceArtifact;
  serviceRequest?: GenerateRequest;
  serviceRunId?: string;
  /** Engine and model captured when this formal run started. */
  serviceIdentity?: ServiceRunIdentity;
  timing: ChatRunTiming;
  /** Local editor provenance; baked/simulated materials default to automatic. */
  editedMaterials?: {answer: boolean; data: boolean; instructions: boolean};
  /** Usage saved with a history record; a run generated on this page reads it from the service. */
  usage?: HistoryUsage;
  /** Where a question sent alone got its material, for the note under the Widget. */
  materialSource?: MaterialSource | null;
};
