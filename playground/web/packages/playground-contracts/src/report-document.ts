import type { SurfaceArtifact } from "@littlepress/ui-foundation-contracts/contracts";

/**
 * The Report fields the Playground displays after `reportLoader.ts` validates them.
 *
 * This is a private view model for the Playground. It is not the Generation Core model,
 * a generated API contract, or a public SDK type. Runtime validation remains the source
 * of truth for every preset and service response.
 */
export type ReportDocument = {
  format_version: "0";
  report_id: string;
  title: string;
  question: string;
  data: ReportDataStatus;
  sources?: ReportSource[];
  issues?: ReportIssue[];
  sections: ReportSection[];
  provenance: ReportProvenance;
  body: SurfaceArtifact;
};

export type ReportDataStatus = {
  input_id: string;
};

export type ReportSource = {
  id: string;
  label: string;
  mock: boolean;
};

export type ReportIssue = {
  kind: "conflict" | "missing_context";
  message: string;
};

export type ReportSection = {
  id: string;
  title: string;
  target: ReportSectionTarget;
};

export type ReportProvenance = {
  method: "hand_authored" | "offline_compile" | "model";
  compiler: string;
  compiler_version: string;
  model_run: ReportModelRun | null;
  note: string | null;
};

export type ReportSectionTarget = {
  surface_id: string;
  component_id: string;
};

export type ReportModelRun = {
  provider: string;
  model: string;
  prompt_version: string;
  run_id: string;
};
