// In-process LP-MDX answer compilation for Hosts without a LittlePress service.
// Lives in the DSH plugin: the SDK package never imports the compiler.
import { authoringGuide, AnswerRequestRejected, compileAnswerArtifact, type CompileAnswerArtifactOptions } from "@littlepress/generation-answer";
import type { AnswerCompileRequest, GenerationError, SurfaceArtifact } from "@littlepress/ui-foundation-contracts";
import { CloudHttpError, CloudProtocolError } from "@littlepress/harness-integrations";

export type LocalAnswerCompilerOptions = CompileAnswerArtifactOptions;

/**
 * The offline counterpart of `CloudAnswerCompiler`: the same `getAuthoringGuide()` and `compile()`
 * calls, answered by the LP-MDX compiler in this process. A rejected request raises the
 * `CloudHttpError` (status 422, `error.code` `validation`) the service answers with; any other
 * compiler failure raises `CloudProtocolError`, as an unusable service answer does.
 *
 * Aborting rejects the pending call at once. The compile already running finishes in the
 * background and its result is dropped: in-process work cannot be preempted.
 */
export class LocalAnswerCompiler {
  readonly #options: LocalAnswerCompilerOptions;

  constructor(options: LocalAnswerCompilerOptions = {}) {
    this.#options = options;
  }

  async getAuthoringGuide(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    return authoringGuide();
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
