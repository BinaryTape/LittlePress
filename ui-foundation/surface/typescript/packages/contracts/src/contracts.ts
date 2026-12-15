export const CONTRACT_VERSION = "1.0" as const;

export type JsonObject = Record<string, unknown>;
export type Footprint = "narrow" | "medium" | "wide";
export type SurfaceState = "loading" | "success" | "empty" | "error" | "approval";
export type ActionRisk = "low" | "medium" | "high";
export type ActionLoadingBehavior = "none" | "component" | "container" | "surface";

export type CatalogReference = { id: string; version: string };

export type ProtocolDescriptor = {
  version: "v1.0";
  schema: "agent_to_renderer";
  schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48";
  media_type: "application/a2ui+json";
};

/** A Host-rendered component the model may place on the surface (`host:<org>.<name>`). */
export type HostComponentDeclaration = {
  name: string;
  summary: string;
  guidance: string;
  /** Closed JSON Schema subset: no `$ref`, `pattern`, `format`, or combinators. */
  props_schema: Record<string, unknown>;
  /**
   * Actions the component draws its own control for. A card that places the component
   * drops a separate button for one of them unless it is in `actions.required`.
   */
  actions: string[];
  /** What a client without this renderer draws instead. It carries no actions. */
  fallback_text: string;
};

export type RenderTarget = {
  protocol: "a2ui";
  protocol_version: "1.0";
  catalog: CatalogReference;
  capabilities: string[];
  host_components?: HostComponentDeclaration[];
};

export type RootChrome = {
  frame: "card" | "none";
  section_dividers: "none" | "subtle" | "strong";
  item_dividers: "none" | "inset" | "full";
};

export type ActionPayloadBinding = {
  source: "data" | "item";
  path: string;
};

export type HostAction = {
  name: string;
  label: string;
  risk: ActionRisk;
  loading_behavior: ActionLoadingBehavior;
  invokes_model: boolean;
  payload_schema: JsonObject;
  payload_bindings: Record<string, ActionPayloadBinding>;
};

export type HostActions = {
  allowed: HostAction[];
  required: string[];
};

export type GenerateRequest = {
  contract_version: typeof CONTRACT_VERSION;
  request_id: string;
  model?: string | null;
  question: string;
  answer?: string | null;
  data?: unknown;
  instructions?: string | null;
  actions: HostActions;
  locale: string;
  footprint: Footprint;
  state: SurfaceState;
  chrome: RootChrome;
  render_target: RenderTarget;
};

/** How an answer is written: Markdown, or Markdown with LittlePress component tags. */
export type AnswerFormat = "markdown" | "lp-mdx";

/** A Host action an LP-MDX answer's buttons may name; the tag writes the payload literally. */
export type AnswerAction = {
  name: string;
  risk: ActionRisk;
  loading_behavior: ActionLoadingBehavior;
  invokes_model: boolean;
  payload_schema: JsonObject;
};

/** Kind of Host-supplied grounding source referenced by `<cite>`. */
export type AnswerSourceKind = "web" | "code" | "file";

/** A Host-supplied grounding source referenced by inline `<cite>` tags. */
export type AnswerSource = {
  id: string;
  kind?: AnswerSourceKind;
  title: string;
  url?: string | null;
  site?: string | null;
  favicon_url?: string | null;
  excerpt?: string | null;
  path?: string | null;
  line_start?: number | null;
  line_end?: number | null;
  preview?: string | null;
  preview_start_line?: number | null;
  file_name?: string | null;
};

/** One key-value attribute shown inside an entity detail card. */
export type AnswerEntityField = {
  label: string;
  value: string;
};

/** A Host-supplied entity referenced by inline `<entity>` tags. */
export type AnswerEntity = {
  id: string;
  name: string;
  category: string;
  image_url?: string | null;
  subtitle?: string | null;
  fields?: AnswerEntityField[] | null;
  url?: string | null;
};

/** Compile the answer written so far into one whole-answer surface (stateless). */
export type AnswerCompileRequest = {
  contract_version: typeof CONTRACT_VERSION;
  request_id: string;
  surface_id: string;
  revision: number;
  answer: string;
  done: boolean;
  locale: string;
  widget?: SurfaceArtifact | null;
  /** Defaults to "markdown"; `actions`, `data`, `exports`, `sources`, and `entities` are read only for "lp-mdx". */
  format?: AnswerFormat;
  actions?: AnswerAction[] | null;
  data?: JsonObject | null;
  /**
   * The `/data/` paths (JSON Pointers, at most 16, each unique) the reader may save as a file:
   * a `<download>` tag draws its button only for a path in this list or below one.
   */
  exports?: string[] | null;
  sources?: AnswerSource[] | null;
  entities?: AnswerEntity[] | null;
};

/** The changes from one revision of a surface to the next, applied only on `base_revision`. */
export type SurfaceUpdate = {
  contract_version: typeof CONTRACT_VERSION;
  surface_id: string;
  base_revision: number;
  revision: number;
  messages: JsonObject[];
};

export type ArtifactSource = { id: string; version: string };
export type AuthoringFormat = { id: string; version: string };

/**
 * The compiled program of one LP-MDX script block. The first four fields equal the `source` of
 * the `LPAegisBlock_Default` artifact that runs it. Keep it with the answer and serve its bytes
 * back to the renderer's Aegis asset loader by `asset_key`; the renderer checks size and hash.
 */
export type ScriptAsset = {
  asset_key: string;
  media_type: "text/javascript";
  size_bytes: number;
  sha256: string;
  content_base64: string;
};

export type SurfaceArtifact = {
  contract_version: typeof CONTRACT_VERSION;
  artifact_id: string;
  request_id: string;
  run_id: string;
  surface_id: string;
  revision: number;
  protocol: ProtocolDescriptor;
  catalog: CatalogReference;
  messages: JsonObject[];
  source: ArtifactSource;
  authoring?: AuthoringFormat | null;
  /** Compiler notes for the Host's logs; renderers never read them. */
  diagnostics?: GenerationErrorDetail[] | null;
  /** Compiled programs of an LP-MDX answer's script blocks, never part of `messages`. */
  scripts?: ScriptAsset[] | null;
};

export type GenerationErrorCode =
  | "validation"
  | "unsupported"
  | "auth"
  | "quota"
  | "timeout"
  | "provider"
  | "cancelled"
  | "internal";

export type GenerationErrorDetail = {
  code: string;
  path?: string;
  message: string;
};

export type GenerationError = {
  code: GenerationErrorCode;
  message: string;
  retryable: boolean;
  retry_after_ms?: number | null;
  details?: GenerationErrorDetail[];
};

export type GenerationEventKind =
  | "started"
  | "progress"
  | "surface"
  | "completed"
  | "failed"
  | "cancelled";

export type GenerationEvent = {
  contract_version: typeof CONTRACT_VERSION;
  event: GenerationEventKind;
  request_id: string;
  run_id: string;
  sequence: number;
  stage: string;
  detail?: string | null;
  artifact?: SurfaceArtifact | null;
  error?: GenerationError | null;
};

export type { ActionOutcome } from "./generated/actionOutcome.js";

export type ActionEvent = {
  contract_version: typeof CONTRACT_VERSION;
  invocation_id: string;
  action_name: string;
  request_id: string;
  run_id: string;
  surface_id: string;
  revision: number;
  item_id?: string | null;
  payload: JsonObject;
};

export type CatalogComponent = {
  name: string;
  wire_name: string;
  props_schema: JsonObject;
  capabilities: string[];
  fallback: "hide" | "replace_with_text" | "fail_surface";
};

export type CatalogManifest = {
  contract_version: typeof CONTRACT_VERSION;
  catalog: CatalogReference;
  protocol: "a2ui";
  protocol_version: "1.0";
  components: CatalogComponent[];
  extends?: CatalogReference | null;
};

export type AuthoringNode = {
  tag: string;
  attributes: Record<string, string>;
  children: AuthoringNode[];
};

export type AuthoringDocument = {
  format: AuthoringFormat;
  root: AuthoringNode;
};

export type SurfaceIR = {
  contract_version: typeof CONTRACT_VERSION;
  surface_id: string;
  catalog: CatalogReference;
  renderer_hints: JsonObject;
  components: JsonObject[];
  data_model: JsonObject;
  authoring: AuthoringFormat;
};

export interface Generator {
  generate(request: GenerateRequest, signal?: AbortSignal): AsyncIterable<GenerationEvent>;
}
