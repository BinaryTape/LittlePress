import type { Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { createLocalAnswerCompiler } from "./local-answers.js";
import { SERVICE_NAME } from "./service.js";

/**
 * The DSH model component: answers written by the model selected in DSH are compiled inside
 * the DSH Host, offline. It needs no settings and never reads an API URL, token or environment.
 */
export const name = "littlepress-local";
export const inject = [SERVICE_NAME];
export const Config = Schema.object({});
export const LPMDX_PRIORITY = 0;

let compiler: ReturnType<typeof createLocalAnswerCompiler> | undefined;

export function apply(ctx: Context) {
  ctx.effect(() => ctx.littlepress.register({
    id: name,
    priority: LPMDX_PRIORITY,
    // One compiler per Host process keeps the typesetter cache across reloads of this component.
    answers: () => compiler ??= createLocalAnswerCompiler(),
  }));
}
