// Adapters for the cross-language parity harness (test/parity.test.mjs). Each entry takes the corpus
// `input` and returns what the frozen corpus in test/parity/ stores as `expected`:
// `{ok: ...}` or `{error: {type, code, path, message}}`.
import { Compiled, compileMarkdown } from './markdown.js';
import { compileAnswerArtifact } from './artifact.js';
import { compileAnswer } from './compiler.js';
import { authoringGuide, authoringGuideSha256 } from './guide.js';
import { compileLpmdx } from './mdx.js';
import { compilePartial } from './streaming.js';

type Entry = (input: any) => Promise<unknown>;

/** `_serialize_compiled`: a `Compiled` as the corpus stores it. */
export function serializeCompiled(compiled: Compiled): Record<string, unknown> {
  return {
    top: [...compiled.top],
    components: Object.fromEntries(compiled.components),
    data: compiled.data,
    diagnostics: compiled.diagnostics,
    open_last: compiled.openLast,
    scripts: Object.fromEntries([...compiled.scripts].map(([key, program]) => [key, Buffer.from(program).toString('base64')])),
    math_overflow: compiled.mathOverflow,
  };
}

/** The corpus form of a rejection: `{type, code, path, message}`. */
export function serializeError(error: unknown): { error: Record<string, unknown> } {
  const failure = error as { name?: string; code?: unknown; path?: unknown; message?: unknown };
  return {
    error: {
      type: failure?.name ?? 'Error',
      code: failure?.code ?? null,
      path: failure?.path ?? null,
      message: String(failure?.message ?? error),
    },
  };
}

/** Run one entry the way `compute` does: a result is `{ok}`, a thrown error is `{error}`. */
export async function run(body: () => unknown | Promise<unknown>): Promise<unknown> {
  try {
    return { ok: JSON.parse(JSON.stringify(await body())) };
  } catch (error) {
    return serializeError(error);
  }
}

export const entries: Record<string, Entry> = {
  compile_markdown: (input) => run(() => serializeCompiled(compileMarkdown(input.text))),
  compile_lpmdx: (input) => run(async () => serializeCompiled(await compileLpmdx(input.text, {
    final: input.final, actions: input.actions ?? [], data: input.data,
    sources: input.sources, entities: input.entities, exports: input.exports,
  }))),
  compile_partial: (input) => run(async () => serializeCompiled(await compilePartial(input.text, {
    final: input.final, format: input.format, actions: input.actions, data: input.data,
    sources: input.sources, entities: input.entities, exports: input.exports,
  }))),
  compile_answer: (input) => run(async () => {
    const bundle = await compileAnswer(input.markdown, {
      surfaceId: input.surface_id, catalogId: input.catalog_id, widgetMessages: input.widget_messages, done: input.done,
      format: input.format, actions: input.actions, data: input.data,
      sources: input.sources, entities: input.entities, exports: input.exports,
    });
    return {
      messages: bundle.messages,
      ...(bundle.diagnostics ? { diagnostics: bundle.diagnostics } : {}),
      ...(bundle.scripts ? { scripts: Object.fromEntries([...bundle.scripts].map(([key, program]) => [key, Buffer.from(program).toString('base64')])) } : {}),
    };
  }),
  compile_answer_artifact: (input) => run(() => compileAnswerArtifact(input)),
  authoring_guide: () => run(() => ({ text: authoringGuide(), sha256: authoringGuideSha256() })),
};
