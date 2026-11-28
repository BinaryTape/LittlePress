/**
 * The A2UI delivery payload (ADR 0004). `messages[0]` is always a
 * `createSurface` carrying the initial components and data model; later
 * `updateDataModel` messages address partial updates by JSON Pointer.
 *
 * Parsing and folding these messages belongs to `@littlepress/renderer-web`;
 * this package only reads the envelope so saved Playground views stay dependency-free.
 */
export type A2uiBundlePayload = {
  messages: unknown[];
  catalog_id?: string;
  page_format?: unknown;
};

export type Bundle = {
  request?: unknown;
  editorial_plan?: unknown;
  lpml_draft?: string;
  original_lpml?: string;
  repaired_lpml?: string;
  diagnostics?: unknown;
  diagnostics_before?: unknown;
  diagnostics_after?: unknown;
  repair_context?: unknown;
  /** Replaces the retired `artifact` key. Hard cut — there is no dual format. */
  a2ui?: unknown;
  /**
   * ADR 0004 orientation pair: the same LPML compiled on both trims, keyed
   * "portrait" / "landscape". One entry equals `a2ui`; a device rotation swaps
   * geometry from here without a new request. Absent on square trims and
   * legacy payloads.
   */
  a2ui_variants?: { portrait?: unknown; landscape?: unknown } | null;
  validation_report?: unknown;
  qa_report?: unknown;
  publish_policy?: unknown;
  trace?: unknown;
};

/** Minimal demo endpoint the playground calls to prove partial updates. */
export type PreviewUpdateRequestPayload = {
  surface_id: string;
  path: string;
  value?: unknown;
};

export type PreviewUpdateResponsePayload = {
  messages: unknown[];
};

export type ServiceHealth = {
  status: string;
  service: string;
  workflow_version: string;
  provider: string | null;
  model: string | null;
};

/** "local" is a model served from the developer's own machine, e.g. LM Studio. */
export type ProviderKind = "offline" | "remote" | "local";

export type ProviderEntry = {
  id: string;
  label: string;
  model: string | null;
  configured: boolean;
  kind: ProviderKind;
  hint: string | null;
  /** Reasoning levels the provider accepts, low to high; empty when it has no such knob. */
  reasoning_levels?: string[];
  /** The level the service sends when the user picks none; null when the API decides. */
  reasoning_default?: string | null;
};

export type ProviderListPayload = {
  default_provider: string;
  providers: ProviderEntry[];
};
