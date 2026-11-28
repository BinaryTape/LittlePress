import {
  CONTRACT_VERSION,
  type AnswerCompileRequest,
  type GenerateRequest,
  type GenerationError,
  type GenerationEvent,
  type Generator,
  type SurfaceArtifact,
  validateContract,
} from "@littlepress/ui-foundation-contracts";

export const CLOUD_API_VERSION = "v1" as const;
export const DEFAULT_GENERATION_PATH = "/v1/widget-generations" as const;
export const DEFAULT_MODELS_PATH = "/v1/models" as const;

export type FetchTransport = (input: string, init: RequestInit) => Promise<Response>;

export type CloudGeneratorOptions = {
  baseUrl: string;
  apiToken?: string;
  fetch?: FetchTransport;
  generationPath?: string;
  headers?: Readonly<Record<string, string>>;
  /**
   * `true` asks Cloud to also emit partial artifacts as sections of the widget complete
   * (progress events with stage `streaming`); the validated surface still ends the run.
   * Default `false`: final surface only.
   */
  partialUi?: boolean;
  /**
   * `"offline"` asks for the deterministic engine: no model call and no cost, for your own
   * tests and CI. Unset sends nothing and Cloud runs `live`, which answers 501
   * `engine_not_configured` on a deployment with no model configured.
   */
  engine?: "live" | "offline";
  /**
   * How many times to resume a stream that closes before a terminal event, sending
   * `Last-Event-ID` so the server replays retained events after that sequence. Cloud Run caps how long one
   * request may live and replaces instances on deploy, and asks clients to reconnect.
   * Early EOF, transport failures and retryable HTTP errors on the event stream (429, 5xx)
   * share this budget. Protocol errors, other HTTP errors, and caller cancellation are not
   * retried. Default 5; `0` fails immediately.
   */
  maxReconnects?: number;
};

export type ModelSummary = {
  readonly id: string;
  readonly provider: string;
  readonly model: string;
};

export type ModelDefaults = {
  readonly widget: string | null;
  readonly report: string | null;
};

export type ModelCatalog = {
  readonly models: readonly ModelSummary[];
  readonly defaults: ModelDefaults;
};

const DEFAULT_MAX_RECONNECTS = 5;
const RECONNECT_BACKOFF_MS = 250;
const CANCEL_CLEANUP_TIMEOUT_MS = 1_000;

// Allow 32 error details with 500-character paths and messages, including JSON escapes.
const ERROR_BODY_LIMIT_BYTES = 256 * 1024;
const ERROR_MESSAGE_LIMIT = 500;

export class CloudProtocolError extends Error {
  override readonly name = "CloudProtocolError";
}

export class CloudHttpError extends Error {
  override readonly name = "CloudHttpError";

  constructor(
    readonly status: number,
    message: string,
    /**
     * The `error` object Cloud sent, the same shape as a `failed` event's `error`:
     * `code`, `retryable`, `retry_after_ms` and `details[]` for a program to branch on.
     * `undefined` when the body was not a Cloud error, for example a proxy's HTML page.
     */
    readonly error?: GenerationError,
  ) {
    super(message);
  }
}

function formatIssues(label: string, issues: ReadonlyArray<{ path: string; message: string }>): string {
  const first = issues[0];
  return `${label} is invalid at ${first?.path ?? "<root>"}: ${first?.message ?? "unknown error"}`;
}

function readModelCatalog(payload: unknown): ModelCatalog {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new CloudProtocolError("Cloud models query must return an object.");
  }
  const value = payload as Record<string, unknown>;
  if (!Array.isArray(value.models)) {
    throw new CloudProtocolError("Cloud models query has an invalid models array.");
  }
  const models = value.models.map((entry, index): ModelSummary => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new CloudProtocolError(`Cloud models query has an invalid model at index ${index}.`);
    }
    const model = entry as Record<string, unknown>;
    if (typeof model.id !== "string" || typeof model.provider !== "string" || typeof model.model !== "string") {
      throw new CloudProtocolError(`Cloud models query has an invalid model at index ${index}.`);
    }
    return { id: model.id, provider: model.provider, model: model.model };
  });
  if (typeof value.defaults !== "object" || value.defaults === null || Array.isArray(value.defaults)) {
    throw new CloudProtocolError("Cloud models query has invalid defaults.");
  }
  const defaults = value.defaults as Record<string, unknown>;
  if ((defaults.widget !== null && typeof defaults.widget !== "string")
      || (defaults.report !== null && typeof defaults.report !== "string")) {
    throw new CloudProtocolError("Cloud models query has invalid defaults.");
  }
  return {
    models,
    defaults: { widget: defaults.widget as string | null, report: defaults.report as string | null },
  };
}

/** Refresh validates JSON and its input budget, without the initial material rule. */
function dataUpdateBody(data: unknown): string {
  const value = { data };
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length) {
    const [item, depth] = stack.pop()!;
    if (Array.isArray(item) || (typeof item === "object" && item !== null)) {
      if (depth >= 200) throw new CloudProtocolError("Refresh JSON exceeds 200 container levels.");
      if (!Array.isArray(item) && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) {
        throw new CloudProtocolError("Replacement data must contain only JSON values.");
      }
      for (const child of Object.values(item)) stack.push([child, depth + 1]);
    } else if ((typeof item === "number" && !Number.isFinite(item)) ||
               (item !== null && !["string", "number", "boolean"].includes(typeof item))) {
      throw new CloudProtocolError("Replacement data must contain finite JSON values.");
    }
  }
  let body: string;
  try { body = JSON.stringify(value); }
  catch (error) { throw new CloudProtocolError("Replacement data must contain only JSON values.", { cause: error }); }
  if (new TextEncoder().encode(body).length > 1024 * 1024) {
    throw new CloudProtocolError("The complete refresh JSON exceeds 1 MiB.");
  }
  return body;
}

function apiUrl(baseUrl: string, path: string): string {
  const normalizedBase = baseUrl.replace(/\/+$/u, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
}

function linkedUrl(baseUrl: string, path: string, label: string): string {
  const base = new URL(baseUrl);
  const linked = new URL(path, base);
  if (linked.origin !== base.origin) {
    throw new CloudProtocolError(`${label} must stay on the configured Cloud origin.`);
  }
  return linked.toString();
}

type GenerationOperation = {
  run_id: string;
  request_id: string;
  event_url: string;
  status_url: string;
};

function parseOperation(payload: unknown, request: GenerateRequest): GenerationOperation {
  if (typeof payload !== "object" || payload === null) {
    throw new CloudProtocolError("Cloud create response must be a generation operation object.");
  }
  const operation = payload as Partial<GenerationOperation>;
  for (const field of ["run_id", "request_id", "event_url", "status_url"] as const) {
    if (typeof operation[field] !== "string" || operation[field].length === 0) {
      throw new CloudProtocolError(`Cloud create response is missing ${field}.`);
    }
  }
  if (operation.request_id !== request.request_id) {
    throw new CloudProtocolError("Cloud operation request_id does not match the GenerateRequest.");
  }
  return operation as GenerationOperation;
}

function takeLines(buffer: string, atEnd: boolean): { lines: string[]; rest: string } {
  const lines: string[] = [];
  let start = 0;
  for (let index = 0; index < buffer.length; index += 1) {
    const character = buffer[index];
    if (character !== "\r" && character !== "\n") continue;
    if (character === "\r" && index === buffer.length - 1 && !atEnd) break;
    lines.push(buffer.slice(start, index));
    if (character === "\r" && buffer[index + 1] === "\n") index += 1;
    start = index + 1;
  }
  if (atEnd && start < buffer.length) {
    lines.push(buffer.slice(start));
    start = buffer.length;
  }
  return { lines, rest: buffer.slice(start) };
}

/**
 * Turn a Cloud refusal into a `CloudHttpError` that keeps what Cloud said.
 *
 * Every Cloud refusal is `{"error": {"code", "message", ...}}`. Anything else (a proxy's HTML
 * page, an empty body) is not a sentence Cloud wrote for the caller, so only the status code
 * is reported. A message without the rest of the contract is still shown, but only an
 * object that matches `GenerationError` is handed over for a program to branch on.
 */
async function httpError(label: string, response: Response): Promise<CloudHttpError> {
  const payload = await errorPayload(response);
  const error = typeof payload === "object" && payload !== null && "error" in payload
    ? (payload as { error?: unknown }).error
    : undefined;
  const raw = typeof error === "object" && error !== null && "message" in error
    ? (error as { message?: unknown }).message
    : undefined;
  const message = typeof raw === "string" && raw
    ? Array.from(raw).slice(0, ERROR_MESSAGE_LIMIT).join("")
    : undefined;
  const cloudError = error !== undefined && validateContract("GenerationError", error).length === 0
    ? error as GenerationError
    : undefined;
  return new CloudHttpError(
    response.status,
    `${label} failed with HTTP ${response.status}${message ? `: ${message}` : "."}`,
    cloudError,
  );
}

/** Cloud says whether to retry; without a Cloud body, 429 and 5xx other than 501 are temporary. */
function isRetryable(error: CloudHttpError): boolean {
  return error.error?.retryable ?? (error.status === 429 || (error.status >= 500 && error.status !== 501));
}

async function errorPayload(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  let payload: unknown;
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > ERROR_BODY_LIMIT_BYTES) return undefined;
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Closing must not replace the HTTP error we are reporting.
    }
    reader.releaseLock();
  }
  return payload;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return typeof error === "object"
    && error !== null
    && "name" in error
    && error.name === "AbortError";
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Cloud generation was cancelled.", "AbortError");
}

async function waitBeforeReconnect(
  attempts: number,
  maxReconnects: number,
  reason: string,
  signal?: AbortSignal,
  cause?: unknown,
  retryAfterMs?: number | null,
): Promise<number> {
  const nextAttempt = attempts + 1;
  if (nextAttempt > maxReconnects) {
    throw new CloudProtocolError(
      `${reason}, and reconnecting ${maxReconnects} time(s) did not reach a terminal event.`,
      { cause },
    );
  }
  if (signal?.aborted) throw abortReason(signal);
  const delay = Math.max(Math.min(RECONNECT_BACKOFF_MS * nextAttempt, 2_000), retryAfterMs ?? 0);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(finish, delay);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal ? abortReason(signal) : new DOMException("Cloud generation was cancelled.", "AbortError"));
    };
    function finish() {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  return nextAttempt;
}

async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: string[] = [];
  let reachedEnd = false;

  const processLine = (line: string): string | undefined => {
    if (line === "") {
      if (dataLines.length === 0) return undefined;
      const payload = dataLines.join("\n");
      dataLines = [];
      return payload;
    }
    if (line.startsWith(":")) return undefined;
    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") dataLines.push(value);
    return undefined;
  };

  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        reachedEnd = true;
        buffer += decoder.decode();
        const drained = takeLines(buffer, true);
        buffer = drained.rest;
        for (const line of drained.lines) {
          const payload = processLine(line);
          if (payload !== undefined) yield payload;
        }
        if (dataLines.length > 0) yield dataLines.join("\n");
        return;
      }

      buffer += decoder.decode(chunk.value, { stream: true });
      const drained = takeLines(buffer, false);
      buffer = drained.rest;
      for (const line of drained.lines) {
        const payload = processLine(line);
        if (payload !== undefined) yield payload;
      }
    }
  } finally {
    try {
      if (!reachedEnd) await reader.cancel();
    } catch {
      // Closing is best effort and must not replace the read or protocol error.
    } finally {
      reader.releaseLock();
    }
  }
}

export class CloudGenerator implements Generator {
  readonly #baseUrl: string;
  readonly #createUrl: string;
  readonly #generationUrl: string;
  readonly #modelsUrl: string;
  readonly #apiToken: string | undefined;
  readonly #fetch: FetchTransport;
  readonly #headers: Readonly<Record<string, string>>;
  readonly #maxReconnects: number;

  constructor(options: CloudGeneratorOptions) {
    if (!/^https?:\/\//u.test(options.baseUrl)) {
      throw new TypeError("Cloud baseUrl must be an absolute HTTP(S) URL.");
    }
    const transport = options.fetch ?? globalThis.fetch;
    if (!transport) throw new TypeError("CloudGenerator requires a fetch transport.");
    this.#baseUrl = options.baseUrl;
    const createUrl = apiUrl(options.baseUrl, options.generationPath ?? DEFAULT_GENERATION_PATH);
    const endpoint = new URL(createUrl);
    this.#generationUrl = `${endpoint.origin}${endpoint.pathname.replace(/\/$/u, "")}`;
    this.#modelsUrl = apiUrl(options.baseUrl, DEFAULT_MODELS_PATH);
    if (options.partialUi) endpoint.searchParams.set("partial_ui", "true");
    if (options.engine) endpoint.searchParams.set("engine", options.engine);
    this.#createUrl = endpoint.toString();
    this.#apiToken = options.apiToken;
    this.#fetch = transport;
    this.#headers = options.headers ?? {};
    const maxReconnects = options.maxReconnects ?? DEFAULT_MAX_RECONNECTS;
    if (!Number.isInteger(maxReconnects) || maxReconnects < 0) {
      throw new TypeError("Cloud maxReconnects must be a non-negative integer.");
    }
    this.#maxReconnects = maxReconnects;
  }

  /**
   * Create a run and yield its events. `request.request_id` is also the `Idempotency-Key`,
   * so it names one attempt: sending it again returns that run, even one that failed. To
   * generate again, send a new `request_id`.
   */
  generate(request: GenerateRequest, signal?: AbortSignal): AsyncIterable<GenerationEvent> {
    const issues = validateContract("GenerateRequest", request);
    if (issues.length > 0) throw new CloudProtocolError(formatIssues("GenerateRequest", issues));
    return this.#stream(request, signal);
  }

  /** Return model IDs accepted by this deployment and both product defaults. */
  async listModels(signal?: AbortSignal): Promise<ModelCatalog> {
    const response = await this.#fetch(this.#modelsUrl, {
      method: "GET", headers: this.#jsonHeaders(), signal,
    });
    if (!response.ok) throw await httpError("Cloud models query", response);
    let payload: unknown;
    try { payload = await response.json(); }
    catch (error) { throw new CloudProtocolError("Cloud models query is not valid JSON.", { cause: error }); }
    return readModelCatalog(payload);
  }

  /** Recover the latest complete artifact after a refresh response or connection was lost. */
  async getArtifact(request: GenerateRequest, runId: string, signal?: AbortSignal): Promise<SurfaceArtifact> {
    const response = await this.#fetch(`${this.#generationUrl}/${encodeURIComponent(runId)}`, {
      method: "GET", headers: this.#jsonHeaders(), signal,
    });
    if (!response.ok) throw await httpError("Cloud generation query", response);
    let payload: unknown;
    try { payload = await response.json(); }
    catch (error) { throw new CloudProtocolError("Cloud generation query is not valid JSON.", { cause: error }); }
    if (typeof payload !== "object" || payload === null) throw new CloudProtocolError("Cloud generation query must be an operation object.");
    const operation = payload as Record<string, unknown>;
    if (operation.run_id !== runId || operation.request_id !== request.request_id) {
      throw new CloudProtocolError("Cloud generation query correlation does not match the request and run.");
    }
    const issues = validateContract("SurfaceArtifact", operation.artifact);
    if (issues.length) throw new CloudProtocolError(formatIssues("SurfaceArtifact", issues));
    const artifact = operation.artifact as SurfaceArtifact;
    if (artifact.run_id !== runId || artifact.request_id !== request.request_id) {
      throw new CloudProtocolError("Cloud artifact correlation does not match the request and run.");
    }
    return artifact;
  }

  /** Refresh raw JSON, then recover the complete artifact to pass to HostBridge.attach().
   * A failed POST or GET leaves the caller's previous artifact untouched. A network error
   * may follow a committed POST: use getArtifact() to recover before retrying the write.
   */
  async updateData(request: GenerateRequest, runId: string, data: GenerateRequest["data"], signal?: AbortSignal): Promise<SurfaceArtifact> {
    const body = dataUpdateBody(data);
    const response = await this.#fetch(`${this.#generationUrl}/${encodeURIComponent(runId)}/data-updates`, {
      method: "POST", headers: { ...this.#jsonHeaders(), "Content-Type": "application/json" },
      body, signal,
    });
    if (!response.ok) throw await httpError("Cloud data update", response);
    let payload: unknown;
    try { payload = await response.json(); }
    catch (error) { throw new CloudProtocolError("Cloud data update is not valid JSON.", { cause: error }); }
    if (typeof payload !== "object" || payload === null) throw new CloudProtocolError("Cloud data update must be an object.");
    const update = payload as Record<string, unknown>;
    if (update.run_id !== runId || update.request_id !== request.request_id || !Number.isInteger(update.revision)) {
      throw new CloudProtocolError("Cloud data update correlation or revision is invalid.");
    }
    const artifact = await this.getArtifact(request, runId, signal);
    if (artifact.surface_id !== update.surface_id || artifact.revision < (update.revision as number)) {
      throw new CloudProtocolError("Cloud query did not return the committed surface revision.");
    }
    return artifact;
  }

  #jsonHeaders(): Record<string, string> {
    return {
      ...this.#headers, "X-LittlePress-Contract-Version": CONTRACT_VERSION, Accept: "application/json",
      ...(this.#apiToken ? { Authorization: `Bearer ${this.#apiToken}` } : {}),
    };
  }

  async *#stream(request: GenerateRequest, signal?: AbortSignal): AsyncGenerator<GenerationEvent> {
    const commonHeaders: Record<string, string> = {
      ...this.#headers,
      "X-LittlePress-Contract-Version": CONTRACT_VERSION,
    };
    if (this.#apiToken) commonHeaders.Authorization = `Bearer ${this.#apiToken}`;

    const createResponse = await this.#fetch(this.#createUrl, {
      method: "POST",
      headers: {
        ...commonHeaders,
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": request.request_id,
        // Answer 202 at once; the events are read from event_url below.
        Prefer: "respond-async",
      },
      body: JSON.stringify(request),
      signal,
    });
    if (!createResponse.ok) throw await httpError("Cloud generation request", createResponse);
    let operationPayload: unknown;
    try {
      operationPayload = await createResponse.json();
    } catch (error) {
      throw new CloudProtocolError(`Cloud create response is not valid JSON: ${String(error)}`);
    }
    const operation = parseOperation(operationPayload, request);
    const eventUrl = linkedUrl(this.#baseUrl, operation.event_url, "event_url");
    const statusUrl = linkedUrl(this.#baseUrl, operation.status_url, "status_url");

    let terminal = false;
    let previousSequence: number | undefined;
    let attempts = 0;
    try {
      // A closed stream is expected rather than exceptional. Cloud Run caps how long one
      // request may live and replaces instances on deploy; its guidance is that clients
      // reconnect. Resume from the last delivered sequence; the server can replay only
      // retained events, which may be terminal-only after a restart.
      while (!terminal) {
        const headers: Record<string, string> = { ...commonHeaders, Accept: "text/event-stream" };
        if (previousSequence !== undefined) headers["Last-Event-ID"] = String(previousSequence);
        let response: Response;
        try {
          response = await this.#fetch(eventUrl, { method: "GET", headers, signal });
        } catch (error) {
          if (!(error instanceof TypeError) || isAbortError(error, signal)) throw error;
          attempts = await waitBeforeReconnect(
            attempts,
            this.#maxReconnects,
            "Cloud SSE transport failed",
            signal,
            error,
          );
          continue;
        }
        if (!response.ok) {
          // The run is still going. Cancelling it over a temporary error would leave the
          // caller nothing to come back to, so treat it like an early close.
          const error = await httpError("Cloud event stream", response);
          if (!isRetryable(error)) throw error;
          attempts = await waitBeforeReconnect(
            attempts,
            this.#maxReconnects,
            "Cloud event stream answered a retryable HTTP error",
            signal,
            error,
            error.error?.retry_after_ms,
          );
          continue;
        }
        const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
        if (!contentType.startsWith("text/event-stream")) {
          try {
            await response.body?.cancel();
          } catch {
            // The media-type error remains the useful failure.
          }
          throw new CloudProtocolError(
            `Cloud response must be text/event-stream, received ${contentType || "no content type"}.`,
          );
        }
        if (!response.body) throw new CloudProtocolError("Cloud response has no SSE body.");

        try {
          for await (const data of sseData(response.body)) {
            if (terminal) throw new CloudProtocolError("Cloud stream sent an event after a terminal event.");
            let payload: unknown;
            try {
              payload = JSON.parse(data);
            } catch (error) {
              throw new CloudProtocolError(`Cloud SSE data is not valid JSON: ${String(error)}`);
            }
            const issues = validateContract("GenerationEvent", payload);
            if (issues.length > 0) throw new CloudProtocolError(formatIssues("GenerationEvent", issues));
            const event = payload as GenerationEvent;
            if (event.request_id !== request.request_id) {
              throw new CloudProtocolError("Cloud event request_id does not match the GenerateRequest.");
            }
            if (event.run_id !== operation.run_id) {
              throw new CloudProtocolError("Cloud event run_id does not match the generation operation.");
            }
            if (previousSequence !== undefined && event.sequence <= previousSequence) {
              throw new CloudProtocolError("Cloud event sequence must strictly increase.");
            }
            previousSequence = event.sequence;
            terminal = event.event === "completed" || event.event === "failed" || event.event === "cancelled";
            yield event;
          }
        } catch (error) {
          if (!(error instanceof TypeError) || isAbortError(error, signal)) throw error;
          attempts = await waitBeforeReconnect(
            attempts,
            this.#maxReconnects,
            "Cloud SSE transport failed",
            signal,
            error,
          );
          continue;
        }

        if (terminal) break;
        attempts = await waitBeforeReconnect(
          attempts,
          this.#maxReconnects,
          "Cloud SSE stream ended before a terminal event",
          signal,
        );
      }
    } finally {
      if (!terminal) {
        const cancelController = new AbortController();
        let cancelTimer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<void>((resolve) => {
          cancelTimer = setTimeout(() => {
            cancelController.abort(new DOMException("Cloud cancellation request timed out.", "TimeoutError"));
            resolve();
          }, CANCEL_CLEANUP_TIMEOUT_MS);
        });
        try {
          const cancelRequest = this.#fetch(`${statusUrl}/cancel`, {
            method: "POST",
            headers: { ...commonHeaders, Accept: "application/json" },
            signal: cancelController.signal,
          }).then(async (cancelResponse) => cancelResponse.body?.cancel());
          await Promise.race([cancelRequest, timeout]);
        } catch {
          // Best effort: cancellation must not hide the stream's original error.
        } finally {
          if (cancelTimer !== undefined) clearTimeout(cancelTimer);
        }
      }
    }
  }
}

export const DEFAULT_ANSWER_COMPILE_PATH = "/v1/answers/compile" as const;
export const DEFAULT_ANSWER_GUIDE_PATH = "/v1/answers/authoring-guide" as const;
export type AnswerCompilerOptions = {
  baseUrl: string;
  apiToken?: string;
  fetch?: FetchTransport;
  headers?: Readonly<Record<string, string>>;
  compilePath?: string;
  guidePath?: string;
};

/**
 * One stateless call to `POST /v1/answers/compile`: the Markdown answer written so far in, the
 * complete `SurfaceArtifact` for its revision out. A retry is the same request again.
 * `AnswerStream` makes these calls as the answer grows.
 */
export class CloudAnswerCompiler {
  readonly #url: string;
  readonly #guideUrl: string;
  readonly #apiToken: string | undefined;
  readonly #fetch: FetchTransport;
  readonly #headers: Readonly<Record<string, string>>;

  constructor(options: AnswerCompilerOptions) {
    if (!/^https?:\/\//u.test(options.baseUrl)) throw new TypeError("Cloud baseUrl must be an absolute HTTP(S) URL.");
    const transport = options.fetch ?? globalThis.fetch;
    if (!transport) throw new TypeError("CloudAnswerCompiler requires a fetch transport.");
    this.#url = new URL(options.compilePath ?? DEFAULT_ANSWER_COMPILE_PATH, options.baseUrl).toString();
    this.#guideUrl = new URL(options.guidePath ?? DEFAULT_ANSWER_GUIDE_PATH, options.baseUrl).toString();
    this.#apiToken = options.apiToken;
    this.#fetch = transport;
    this.#headers = options.headers ?? {};
  }

  /**
   * The LP-MDX authoring guide, Markdown for the system prompt of the model that writes the
   * answer (`GET /v1/answers/authoring-guide`). The same text on every call until the service
   * is updated, so read it once and keep it. It names no action and no data key:
   * `answerSystemPrompt` adds the Host's section.
   */
  async getAuthoringGuide(signal?: AbortSignal): Promise<string> {
    const response = await this.#fetch(this.#guideUrl, {
      method: "GET",
      headers: {
        ...this.#headers,
        Accept: "application/json",
        ...(this.#apiToken ? { Authorization: `Bearer ${this.#apiToken}` } : {}),
      },
      signal,
    });
    if (!response.ok) throw await httpError("Cloud authoring guide", response);
    let payload: unknown;
    try { payload = await response.json(); }
    catch (error) { throw new CloudProtocolError("Cloud authoring guide is not valid JSON.", { cause: error }); }
    const body = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
    if (body.format !== "lp-mdx" || typeof body.guide !== "string" || !body.guide) {
      throw new CloudProtocolError("Cloud authoring guide has no LP-MDX guide.");
    }
    return body.guide;
  }

  async compile(request: AnswerCompileRequest, signal?: AbortSignal): Promise<SurfaceArtifact> {
    const issues = validateContract("AnswerCompileRequest", request);
    if (issues.length) throw new CloudProtocolError(formatIssues("AnswerCompileRequest", issues));
    const response = await this.#fetch(this.#url, {
      method: "POST",
      headers: {
        ...this.#headers,
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(this.#apiToken ? { Authorization: `Bearer ${this.#apiToken}` } : {}),
      },
      body: JSON.stringify(request),
      signal,
    });
    if (!response.ok) throw await httpError("Cloud answer compile", response);
    let artifact: unknown;
    try { artifact = await response.json(); }
    catch (error) { throw new CloudProtocolError("Cloud answer compile is not valid JSON.", { cause: error }); }
    const artifactIssues = validateContract("SurfaceArtifact", artifact);
    if (artifactIssues.length) throw new CloudProtocolError(formatIssues("SurfaceArtifact", artifactIssues));
    const typed = artifact as SurfaceArtifact;
    if (typed.surface_id !== request.surface_id || typed.revision !== request.revision || typed.request_id !== request.request_id) {
      throw new CloudProtocolError("Cloud answer compile correlation does not match the request.");
    }
    return typed;
  }
}
