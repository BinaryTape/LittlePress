import {
  CONTRACT_VERSION,
  type ActionEvent,
  type AnswerAction,
  type GenerateRequest,
  type HostAction,
  type JsonObject,
  type SurfaceArtifact,
  validateActionEvent,
  validateContract,
  validateHostActionPayload,
} from "@littlepress/contracts";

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

/**
 * The prefix of a Widget's component ids inside an answer. Its actions are a `GenerateRequest`'s,
 * checked by `HostBridge`, so they never count as the answer offering an action.
 */
const WIDGET_PREFIX = "w.";
/** Where the answer compiler puts a declared action's event: a button's or image's tap, a form's submit. */
const EVENT_KEYS = ["tapAction", "submitAction"] as const;

/**
 * Check one event from an LP-MDX answer's button, image or form before the Host acts on it.
 *
 * `actions` are the ones passed to `AnswerStream` for that answer. The action must be declared
 * there and `payload` must match its `payload_schema`. With `answer` (that answer's final
 * artifact), a button, image or form of the answer must also name the action (an answer whose
 * surface was deleted names none); a Widget shown with the answer does not count. Choosing which
 * answer to pass (this user's, the one the event came from) is the Host's job. Returns the declared action; throws `HostActionError` otherwise.
 * Error text names fields and rules, never the payload's values.
 *
 * Only the check: what the action means, running it once per event, and the reply stay with the Host.
 */
export function checkAnswerAction(
  actions: readonly AnswerAction[],
  actionName: string,
  payload: unknown,
  options: { answer?: SurfaceArtifact | null } = {},
): AnswerAction {
  const declared = answerActions(actions);
  const action = typeof actionName === "string" ? declared.get(actionName) : undefined;
  // The name came with the event, so it is not repeated here.
  if (!action) throw new HostActionError("The event names an action this answer does not declare.");
  if (options.answer != null && !offeredActions(options.answer).has(action.name)) {
    throw new HostActionError(`Action ${action.name} is not offered by this answer.`);
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new HostActionError(`Action ${action.name} payload must be a JSON object.`);
  }
  // Only `payload_schema` is read: an answer action is a Widget action without label and bindings.
  const [issue] = validateHostActionPayload({ payload_schema: action.payload_schema } as HostAction, payload as JsonObject);
  if (issue?.code === "invalid_payload_schema") {
    throw new HostActionError(`Action ${action.name} payload cannot be checked: its payload_schema is invalid.`);
  }
  if (issue) {
    throw new HostActionError(`Action ${action.name} payload does not match its schema at ${issue.path}: ${issue.message}`);
  }
  return action;
}

function answerActions(actions: readonly AnswerAction[]): Map<string, AnswerAction> {
  if (!Array.isArray(actions)) throw new HostActionError("Answer actions must be a list.");
  // Checked exactly as the compile request checks them: each action, their number, unique names.
  const [issue] = validateContract("AnswerCompileRequest", {
    contract_version: "1.0",
    request_id: "answer_action_check",
    surface_id: "answer_action_check",
    revision: 0,
    answer: "",
    done: true,
    locale: "en",
    format: "lp-mdx",
    actions,
  });
  if (issue) throw new HostActionError(`Answer actions are invalid at ${issue.path}.`);
  return new Map(actions.map((action) => [action.name, action]));
}

function offeredActions(answer: SurfaceArtifact): Set<string> {
  const [issue] = validateContract("SurfaceArtifact", answer);
  if (issue) throw new HostActionError(`The answer is not a valid SurfaceArtifact at ${issue.path}.`);
  // The components the Web renderer holds after every message, folded as its applyMessages does
  // (ui-foundation/surface/typescript/packages/renderer-web/src/core/state.ts): the first
  // createSurface creates the surface and any later one is refused (`duplicate_surface`), even
  // after a delete; updateComponents replaces components by id; deleteSurface empties the surface
  // for good, and every later message to it is refused (`deleted_surface`).
  const components = new Map<unknown, Record<string, unknown>>();
  let surfaceId: unknown = null;
  let deleted = false;
  const put = (body: Record<string, unknown>) => {
    if (!Array.isArray(body.components)) return;
    for (const component of body.components) if (isRecord(component)) components.set(component.id, component);
  };
  for (const message of answer.messages) {
    const create = message.createSurface;
    if (isRecord(create)) {
      if (surfaceId === null) {
        surfaceId = create.surfaceId;
        put(create);
      }
      continue;
    }
    for (const [operation, body] of [["updateComponents", message.updateComponents], ["deleteSurface", message.deleteSurface]] as const) {
      if (!isRecord(body) || surfaceId === null || deleted || body.surfaceId !== surfaceId) continue;
      if (operation === "deleteSurface") {
        components.clear();
        deleted = true;
      } else put(body);
    }
  }
  if (deleted) throw new HostActionError("This answer's surface was deleted, so it offers no actions.");
  const offered = new Set<string>();
  for (const [id, component] of components) {
    if (typeof id === "string" && id.startsWith(WIDGET_PREFIX)) continue;
    for (const key of EVENT_KEYS) {
      const action = component[key];
      const event = isRecord(action) ? action.event : undefined;
      const name = isRecord(event) ? event.name : undefined;
      if (typeof name === "string") offered.add(name);
    }
  }
  return offered;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
