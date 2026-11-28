import {
  CONTRACT_VERSION,
  type Footprint,
  type GenerateRequest,
  type GenerationEvent,
  type Generator,
  type HostActions,
  type RenderTarget,
  type RootChrome,
  type SurfaceArtifact,
  type SurfaceState,
  validateContract,
} from "@littlepress/ui-foundation-contracts";

import { type ActionInvocation, HostBridge } from "./host.js";

export type DshPresentationInput = {
  requestId: string;
  question: string;
  answer?: string | null;
  data?: GenerateRequest["data"];
  instructions?: string | null;
  actions: HostActions;
  locale: string;
  footprint: Footprint;
  state: SurfaceState;
  chrome: RootChrome;
  renderTarget: RenderTarget;
};

export type DshRendererWiring = {
  onAction(input: ActionInvocation): Promise<unknown>;
};

export interface DshRendererSlot {
  render(artifact: SurfaceArtifact, wiring: DshRendererWiring): void | Promise<void>;
}

export type DshAdapterOptions = {
  generator: Generator;
  host: HostBridge;
  renderer: DshRendererSlot;
};

export function createDshGenerateRequest(input: DshPresentationInput): GenerateRequest {
  const request: GenerateRequest = {
    contract_version: CONTRACT_VERSION,
    request_id: input.requestId,
    question: input.question,
    ...(input.answer === undefined ? {} : { answer: input.answer }),
    ...(input.data === undefined ? {} : { data: input.data }),
    ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
    actions: input.actions,
    locale: input.locale,
    footprint: input.footprint,
    state: input.state,
    chrome: input.chrome,
    render_target: input.renderTarget,
  };
  const issues = validateContract("GenerateRequest", request);
  if (issues.length > 0) {
    const first = issues[0];
    throw new Error(`DSH materials cannot form GenerateRequest at ${first?.path}: ${first?.message}`);
  }
  return request;
}

export class DshAdapter {
  readonly #generator;
  readonly #host: HostBridge;
  readonly #renderer: DshRendererSlot;

  constructor(options: DshAdapterOptions) {
    this.#generator = options.generator;
    this.#host = options.host;
    this.#renderer = options.renderer;
  }

  present(input: DshPresentationInput, signal?: AbortSignal): AsyncIterable<GenerationEvent> {
    return this.#present(input, signal);
  }

  async *#present(input: DshPresentationInput, signal?: AbortSignal): AsyncGenerator<GenerationEvent> {
    const request = createDshGenerateRequest(input);
    const rendered = new Set<string>();
    for await (const event of this.#generator.generate(request, signal)) {
      const artifact = event.artifact;
      if (artifact) {
        const renderKey = `${artifact.artifact_id}:${artifact.revision}`;
        if (!rendered.has(renderKey)) {
          rendered.add(renderKey);
          const surface = this.#host.attach(request, artifact);
          await this.#renderer.render(artifact, {
            onAction: (action) => surface.dispatch(action),
          });
        }
      }
      yield event;
    }
  }
}
