import {
  CONTRACT_VERSION,
  type ActionEvent,
  type GenerateRequest,
  type HostAction,
  type JsonObject,
  type SurfaceArtifact,
  validateActionEvent,
  validateContract,
} from "@littlepress/ui-foundation-contracts";

export type PartnerActionHandler = (event: ActionEvent) => unknown | Promise<unknown>;

export type ActionInvocation = {
  actionName: string;
  payload: JsonObject;
  invocationId?: string;
  itemId?: string | null;
};

type InvocationRecord = {
  fingerprint: string;
  result: Promise<unknown>;
};

export class HostActionError extends Error {
  override readonly name: string = "HostActionError";
}

export class IdempotencyConflictError extends HostActionError {
  override readonly name: string = "IdempotencyConflictError";
}

function formatIssues(label: string, issues: ReadonlyArray<{ path: string; message: string }>): string {
  const first = issues[0];
  return `${label} is invalid at ${first?.path ?? "<root>"}: ${first?.message ?? "unknown error"}`;
}

function invocationId(): string {
  return `invoke_${globalThis.crypto.randomUUID()}`;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalize(entry)]),
  );
}

export class HostBridge {
  readonly #handlers = new Map<string, PartnerActionHandler>();
  readonly #invocations = new Map<string, InvocationRecord>();
  readonly #createInvocationId: () => string;

  constructor(options: { createInvocationId?: () => string } = {}) {
    this.#createInvocationId = options.createInvocationId ?? invocationId;
  }

  register(actionName: string, handler: PartnerActionHandler): () => void {
    if (this.#handlers.has(actionName)) throw new HostActionError(`Handler ${actionName} is already registered.`);
    this.#handlers.set(actionName, handler);
    return () => {
      if (this.#handlers.get(actionName) === handler) this.#handlers.delete(actionName);
    };
  }

  attach(request: GenerateRequest, artifact: SurfaceArtifact): SurfaceHostBridge {
    const requestIssues = validateContract("GenerateRequest", request);
    if (requestIssues.length > 0) throw new HostActionError(formatIssues("GenerateRequest", requestIssues));
    const artifactIssues = validateContract("SurfaceArtifact", artifact);
    if (artifactIssues.length > 0) throw new HostActionError(formatIssues("SurfaceArtifact", artifactIssues));
    if (artifact.request_id !== request.request_id) {
      throw new HostActionError("SurfaceArtifact request_id does not match the GenerateRequest.");
    }
    if (
      artifact.catalog.id !== request.render_target.catalog.id
      || artifact.catalog.version !== request.render_target.catalog.version
    ) {
      throw new HostActionError("SurfaceArtifact catalog does not match the requested render target.");
    }
    return new BoundSurfaceHostBridge(
      request,
      artifact,
      this.#handlers,
      this.#invocations,
      this.#createInvocationId,
    );
  }

  /**
   * Bind the Widget that a whole answer shows after its text. The Widget's actions keep
   * their own identity: the original request, its real run, its own surface and revision,
   * and the actions that request allowed. The answer artifact must hold exactly that
   * Widget's components under the `w.` prefix, or the attach is refused.
   */
  attachAnswer(
    answer: SurfaceArtifact,
    widget: { request: GenerateRequest; artifact: SurfaceArtifact },
  ): SurfaceHostBridge {
    const answerIssues = validateContract("SurfaceArtifact", answer);
    if (answerIssues.length > 0) throw new HostActionError(formatIssues("SurfaceArtifact", answerIssues));
    const bridge = this.attach(widget.request, widget.artifact);
    // The compiler joins the Widget as its messages leave it: later updateComponents replace
    // components by id or add new ones, so compare with that final set, not the first message.
    const components = (artifact: SurfaceArtifact) => {
      const table = new Map<string, { id?: unknown }>();
      for (const message of artifact.messages) {
        const body = (message.createSurface ?? message.updateComponents) as { components?: { id?: unknown }[] } | undefined;
        for (const component of body?.components ?? []) table.set(String(component.id), component);
      }
      return [...table.values()];
    };
    const inAnswer = new Map(
      (answer.messages[0]?.createSurface as { components?: { id?: unknown }[] } | undefined)?.components
        ?.filter((component) => typeof component.id === "string" && component.id.startsWith("w."))
        .map((component) => [String(component.id).slice(2), component]) ?? [],
    );
    const fromWidget = components(widget.artifact);
    const matches = fromWidget.length === inAnswer.size && fromWidget.every((component) => {
      const moved = inAnswer.get(String(component.id));
      return moved !== undefined && sameWidgetComponent(component, moved);
    });
    if (!matches) throw new HostActionError("The answer does not hold this Widget's components under w.");
    return bridge;
  }

  dispose(): void {
    this.#invocations.clear();
  }
}

/**
 * The answer moves a Widget's ids and child references under `w.`: the component's `id`, its
 * `children` ids and a child template's `componentId`. Nothing else changes, so an `id` inside
 * its data or an action's context is compared as it is.
 */
function sameWidgetComponent(original: unknown, moved: unknown): boolean {
  if (typeof moved !== "object" || moved === null || Array.isArray(moved)) return false;
  // Not under `w.` is not one of the Widget's components: it can never equal the original.
  const restore = (id: unknown) => (typeof id === "string" && id.startsWith("w.") ? id.slice(2) : { unmoved: id });
  const component = moved as Record<string, unknown>;
  const restored: Record<string, unknown> = { ...component, id: restore(component.id) };
  const children = component.children;
  if (Array.isArray(children)) restored.children = children.map(restore);
  else if (typeof children === "object" && children !== null && "componentId" in children) {
    restored.children = { ...children, componentId: restore((children as Record<string, unknown>).componentId) };
  }
  return JSON.stringify(canonicalize(restored)) === JSON.stringify(canonicalize(original));
}

export interface SurfaceHostBridge {
  createActionEvent(input: ActionInvocation): ActionEvent;
  dispatch(input: ActionInvocation): Promise<unknown>;
}

class BoundSurfaceHostBridge implements SurfaceHostBridge {
  readonly #actions: ReadonlyMap<string, HostAction>;
  readonly #handlers: ReadonlyMap<string, PartnerActionHandler>;
  readonly #artifact: SurfaceArtifact;
  readonly #request: GenerateRequest;
  readonly #createInvocationId: () => string;
  readonly #invocations: Map<string, InvocationRecord>;

  constructor(
    request: GenerateRequest,
    artifact: SurfaceArtifact,
    handlers: ReadonlyMap<string, PartnerActionHandler>,
    invocations: Map<string, InvocationRecord>,
    createInvocationId: () => string,
  ) {
    this.#request = request;
    this.#artifact = artifact;
    this.#handlers = handlers;
    this.#invocations = invocations;
    this.#createInvocationId = createInvocationId;
    this.#actions = new Map(request.actions.allowed.map((action) => [action.name, action]));
  }

  createActionEvent(input: ActionInvocation): ActionEvent {
    const action = this.#actions.get(input.actionName);
    if (!action) throw new HostActionError(`Action ${input.actionName} is not allowed for this surface.`);
    const itemBindings = Object.entries(action.payload_bindings).filter(
      ([, binding]) => binding.source === "item",
    );
    if (itemBindings.length > 0 && !input.itemId) {
      throw new HostActionError(`Item-bound action ${input.actionName} requires a stable itemId.`);
    }
    const mismatchedId = itemBindings.find(
      ([field, binding]) => binding.path === "/id" && input.payload[field] !== input.itemId,
    );
    if (mismatchedId) {
      throw new HostActionError(
        `Action payload field ${mismatchedId[0]} must match the renderer itemId.`,
      );
    }
    const event: ActionEvent = {
      contract_version: CONTRACT_VERSION,
      invocation_id: input.invocationId ?? this.#createInvocationId(),
      action_name: input.actionName,
      request_id: this.#request.request_id,
      run_id: this.#artifact.run_id,
      surface_id: this.#artifact.surface_id,
      revision: this.#artifact.revision,
      payload: input.payload,
      ...(input.itemId === undefined ? {} : { item_id: input.itemId }),
    };
    const issues = validateActionEvent(action, event);
    if (issues.length > 0) throw new HostActionError(formatIssues("ActionEvent", issues));
    return event;
  }

  dispatch(input: ActionInvocation): Promise<unknown> {
    const event = this.createActionEvent(input);
    const fingerprint = JSON.stringify(canonicalize(event));
    const previous = this.#invocations.get(event.invocation_id);
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        throw new IdempotencyConflictError(
          `Invocation ID ${event.invocation_id} was already used for different action content.`,
        );
      }
      return previous.result;
    }
    const handler = this.#handlers.get(event.action_name);
    if (!handler) throw new HostActionError(`No Partner handler is registered for ${event.action_name}.`);

    const result = Promise.resolve().then(() => handler(event));
    this.#invocations.set(event.invocation_id, { fingerprint, result });
    return result;
  }
}
