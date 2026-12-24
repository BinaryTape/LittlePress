// In-process LP-MDX answer compilation for Hosts without a LittlePress service.
// Lives in the DSH plugin: the SDK package never imports the compiler.
import {
  authoringGuide, AnswerRequestRejected, AnswerStream, compileAnswerArtifact, LITTLEPRESS_CATALOG_ID, mayHaveScript,
  type CompileAnswerArtifactOptions,
} from "@littlepress/generation-answer";
import type { AnswerCompileRequest, GenerationError, JsonObject, SurfaceArtifact } from "@littlepress/contracts";
import {
  CloudHttpError, CloudProtocolError, type AnswerSession, type AnswerSessionRequest, type IncrementalAnswerCompiler,
} from "@littlepress/integrations";

export type LocalAnswerCompilerOptions = CompileAnswerArtifactOptions;

/**
 * The offline counterpart of `CloudAnswerCompiler`: the same `getAuthoringGuide()` and `compile()`
 * calls, answered by the LP-MDX compiler in this process. A rejected request raises the
 * `CloudHttpError` (status 422, `error.code` `validation`) the service answers with; any other
 * compiler failure raises `CloudProtocolError`, as an unusable service answer does.
 *
 * `open()` compiles one answer as it grows, so each streamed step costs the new text, not the
 * whole answer; `AnswerStream` uses it between the first snapshot and the finished answer.
 *
 * Aborting rejects the pending call at once. The compile already running finishes in the
 * background and its result is dropped: in-process work cannot be preempted.
 */
export class LocalAnswerCompiler implements IncrementalAnswerCompiler {
  readonly #options: LocalAnswerCompilerOptions;

  constructor(options: LocalAnswerCompilerOptions = {}) {
    this.#options = options;
  }

  async getAuthoringGuide(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    return authoringGuide();
  }

  open(request: AnswerSessionRequest): AnswerSession {
    return new LocalAnswerSession(request, this.#options);
  }

  async compile(request: AnswerCompileRequest, signal?: AbortSignal): Promise<SurfaceArtifact> {
    signal?.throwIfAborted();
    try {
      return await untilAborted(compileAnswerArtifact(request, this.#options), signal);
    } catch (error) {
      if (signal?.aborted && error === signal.reason) throw error;
      if (error instanceof AnswerRequestRejected) {
        const detail = { code: error.code, path: error.path || "/widget", message: error.message };
        const body: GenerationError = { code: "validation", message: error.message, retryable: false, details: [detail] };
        throw new CloudHttpError(422, `Local answer compile rejected the request: ${error.message}`, body);
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new CloudProtocolError(`Local answer compile failed: ${reason}`, { cause: error });
    }
  }
}

/** `work`, or the abort reason as soon as `signal` aborts, whichever comes first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * One answer on the compiler's own `AnswerStream`, which keeps the blocks it already compiled.
 * An LP-MDX answer with a script block gives up (`null`): the block's program travels with a
 * whole artifact, and the stream would compile the whole text for it anyway.
 */
class LocalAnswerSession implements AnswerSession {
  readonly #stream: AnswerStream;
  readonly #lpmdx: boolean;
  #text = "";
  #closed = false;

  constructor(request: AnswerSessionRequest, options: LocalAnswerCompilerOptions) {
    this.#lpmdx = request.format === "lp-mdx";
    this.#stream = new AnswerStream(request.surface_id, LITTLEPRESS_CATALOG_ID, {
      // `AnswerStream` in the SDK sets the pace; every feed here compiles.
      minInterval: 0,
      format: request.format ?? "markdown",
      actions: request.actions ?? null,
      data: (request.data as JsonObject | undefined) ?? null,
      exports: request.exports ?? null,
      sources: request.sources ?? null,
      entities: request.entities ?? null,
      scripts: options.scripts,
      typesetter: options.typesetter,
    });
  }

  async feed(delta: string): Promise<JsonObject[] | null> {
    if (this.#closed) return null;
    this.#text += delta;
    if (this.#lpmdx && mayHaveScript(this.#text)) {
      this.close();
      return null;
    }
    return (await this.#stream.feed(delta)) as JsonObject[];
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stream.dispose();
  }
}
