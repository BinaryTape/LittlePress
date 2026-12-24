// Compile a whole answer, optionally followed by this turn's Widget, into one Surface.
// Backed by the shared Rust WASM core.
import { AnswerCoreError, dumpCoreJson, parseCoreError, sanitizeJson, wasmCore } from './_core.js';
import { AnswerCompileError, checkMessages } from './checks.js';
import type { Json } from './markdown.js';
import type { AnswerAction, AnswerEntity, AnswerSource } from './mdx.js';
import type { ScriptChecker } from './scripts.js';
import { compilePartial, rootComponent, type AnswerFormat, type Message } from './streaming.js';
import type { Typesetter } from './typeset.js';

export const WIDGET_PREFIX = 'w.';

export interface CompileAnswerOptions {
  surfaceId: string;
  catalogId: string;
  widgetMessages?: Message[] | null;
  done?: boolean;
  format?: AnswerFormat;
  actions?: readonly AnswerAction[] | null;
  data?: Json | null;
  exports?: readonly string[] | null;
  sources?: readonly AnswerSource[] | null;
  entities?: readonly AnswerEntity[] | null;
  scripts?: ScriptChecker;
  typesetter?: Typesetter;
}

export interface AnswerBundle {
  messages: Message[];
  diagnostics?: Record<string, string>[];
  scripts?: Map<string, Uint8Array>;
}

export async function compileAnswer(markdown: string, options: CompileAnswerOptions): Promise<AnswerBundle> {
  const done = options.done ?? true;
  const format = options.format ?? 'markdown';
  const compiled = await compilePartial(markdown, {
    final: done, format, actions: options.actions, data: options.data, sources: options.sources,
    entities: options.entities, exports: options.exports, scripts: options.scripts,
    typesetter: options.typesetter,
  });
  let components: Json[] = [rootComponent([...compiled.top]), ...compiled.ordered()];
  let dataModel: Json = { runtimeState: { answerState: done ? 'done' : 'streaming' } };
  Object.assign(dataModel, structuredClone(compiled.data));
  if (options.widgetMessages?.length) {
    [components, dataModel] = appendWidget(components, dataModel, options.widgetMessages);
  }
  const bundle: AnswerBundle = {
    messages: checkMessages([{
      version: 'v1.0',
      createSurface: { surfaceId: options.surfaceId, catalogId: options.catalogId, components, dataModel },
    }]),
  };
  if (format === 'lp-mdx') {
    bundle.diagnostics = compiled.diagnostics;
    bundle.scripts = new Map(compiled.scripts);
  }
  return bundle;
}

export function appendWidget(components: Json[], dataModel: Json, widgetMessages: Message[]): [Json[], Json] {
  try {
    const raw = wasmCore().appendWidget(
      dumpCoreJson(sanitizeJson(components)),
      dumpCoreJson(sanitizeJson(dataModel)),
      dumpCoreJson(sanitizeJson(widgetMessages)),
    );
    return JSON.parse(raw) as [Json[], Json];
  } catch (error) {
    if (error instanceof AnswerCoreError) throw error;
    throw new AnswerCompileError(parseCoreError(error).message);
  }
}

export function foldMessages(messages: Message[]): [Json[], Json] {
  try {
    const raw = wasmCore().foldMessages(dumpCoreJson(sanitizeJson(messages)));
    return JSON.parse(raw) as [Json[], Json];
  } catch (error) {
    if (error instanceof AnswerCoreError) throw error;
    throw new AnswerCompileError(parseCoreError(error).message);
  }
}

export function setPointer(document: unknown, pointer: string, value: unknown): unknown {
  try {
    const raw = wasmCore().setPointer(
      dumpCoreJson(sanitizeJson(document)),
      pointer,
      dumpCoreJson(sanitizeJson(value)),
    );
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof AnswerCoreError) throw error;
    throw new AnswerCompileError(parseCoreError(error).message);
  }
}
