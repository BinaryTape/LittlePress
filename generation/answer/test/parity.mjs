// Adapters for the cross-language parity harness (parity.test.mjs). Each entry takes the corpus
// `input` and returns what the frozen corpus in test/parity/ stores as `expected`:
// `{ok: ...}` or `{error: {type, code, path, message}}`.
import { compileMarkdown } from '../dist/markdown.js';
import { compileAnswerArtifact } from '../dist/artifact.js';
import { compileAnswer } from '../dist/compiler.js';
import { authoringGuide, authoringGuideSha256 } from '../dist/guide.js';
import { compileLpmdx } from '../dist/mdx.js';
import { compilePartial } from '../dist/streaming.js';

const base64Scripts = (scripts) => Object.fromEntries([...scripts].map(([key, program]) => [key, Buffer.from(program).toString('base64')]));

/** `_serialize_compiled`: a `Compiled` as the corpus stores it. */
export function serializeCompiled(compiled) {
  return {
    top: [...compiled.top],
    components: Object.fromEntries(compiled.components),
    data: compiled.data,
    diagnostics: compiled.diagnostics,
    open_last: compiled.openLast,
    scripts: base64Scripts(compiled.scripts),
    math_overflow: compiled.mathOverflow,
  };
}

/** The corpus form of a rejection: `{type, code, path, message}`. */
export function serializeError(error) {
  return {
    error: {
      type: error?.name ?? 'Error',
      code: error?.code ?? null,
      path: error?.path ?? null,
      message: String(error?.message ?? error),
    },
  };
}

/** Run one entry the way `compute` does: a result is `{ok}`, a thrown error is `{error}`. */
export async function run(body) {
  try {
    return { ok: JSON.parse(JSON.stringify(await body())) };
  } catch (error) {
    return serializeError(error);
  }
}

// Code highlighting is the one intended difference: the goldens hold pygments tokens, the compiler uses highlight.js.
// Token arrays of code blocks are compared separately (see highlight tests), never here.
export function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value === null || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'tokens' && value.component === 'LPCodeBlock_Default') continue;
    out[key] = normalize(item);
  }
  return out;
}

export const entries = {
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
      ...(bundle.scripts ? { scripts: base64Scripts(bundle.scripts) } : {}),
    };
  }),
  compile_answer_artifact: (input) => run(() => compileAnswerArtifact(input)),
  authoring_guide: () => run(() => ({ text: authoringGuide(), sha256: authoringGuideSha256() })),
};
