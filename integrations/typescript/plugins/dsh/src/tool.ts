import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-settings";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { Generator } from "@littlepress/ui-foundation-contracts";
import { Config } from "./config.js";
import { LittlePressService, SERVICE_NAME, useCustomSettingsPage } from "./service.js";
import { executeWidget, type WidgetToolValue } from "./widget.js";
import { automaticLocale, installPresentation, presentationContext } from "./presentation.js";
import { androidAnswerTransport } from "./answer-android.js";
import {
  AnswerHostController,
  attachAnswerHostToAgent,
  registerAnswerRemoteService,
} from "./answer-host.js";

/**
 * The core component: it renders LittlePress cards (the answer Host and the client renderer) and
 * provides the `littlepress` service. Producer components register card sources with it; without
 * any source, answers stay native and the widget tool is not offered.
 */
export const inject = ["agents"];
export const name = "littlepress";
export { Config } from "./config.js";
export type { CardSource } from "./service.js";
export { LittlePressService } from "./service.js";

export function createWidgetTool(
  generator?: Generator | (() => Generator | undefined),
  prepared?: (agent: Agent | undefined, questionId: string) => WidgetToolValue | undefined,
  defaultLocale?: () => string,
) {
  return defineTool({
    name: "littlepress_widget",
    description: "Request a read-only LittlePress card from the configured Widget API using this conversation's original question, existing answer and successful business tool results. Call directly as a native tool, never through run_code. The Host supplies the materials; do not write LPML or rewrite business data. Requires a configured LittlePress API. No forms, inputs or business actions.",
    parameters: {
      locale: { type: "string", description: "BCP 47 language for a new manual request; defaults to the Host language (or en when unavailable). A prepared automatic card has already been generated and does not use this parameter." },
    },
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{ type: "text", text: String(value.summary) }],
      presentationMeta: (_args, value): ReturnType<NonNullable<ToolDefinition["output"]["presentationMeta"]>> => ({
        littlepress: { version: 1, artifact: value.artifact, questionId: value.questionId },
      }),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      exec.signal.throwIfAborted();
      if (exec.parent !== undefined) throw new Error("LittlePress requires a direct native tool call so DSH can save the card metadata.");
      const presentation = presentationContext(exec.agent);
      if (!presentation || (!presentation.answer && !Object.keys(presentation.data).length)) throw new Error("LittlePress needs an existing answer or successful business tool results for the current question.");
      if (presentation.automatic) {
        const value = prepared?.(exec.agent, presentation.questionId);
        if (!value) throw new Error("The prepared card is no longer available.");
        return JSON.parse(JSON.stringify(value));
      }
      const activeGenerator = typeof generator === "function" ? generator() : generator;
      if (!activeGenerator) throw new Error("Open Plugins → @littlepress/dsh, turn on LittlePress service, enter the API URL and API token, and save.");
      const controller = new AbortController();
      const signal = AbortSignal.any([exec.signal, controller.signal]);
      const dispose = exec.agent?.ctx.on("session/event", (session, event) => {
        if (session === exec.agent?.session && (event.type === "turn/start" || (event.type === "user/message" && event.data.source.kind === "user" && event.data.id !== presentation.questionId))) {
          controller.abort(new DOMException("A newer question replaced this card request.", "AbortError"));
        }
      });
      try {
        const value = await executeWidget({
          question: presentation.question,
          ...(presentation.answer ? { answer: presentation.answer } : {}),
          ...(Object.keys(presentation.data).length ? { data: presentation.data } : {}),
          locale: args.locale ?? defaultLocale?.(),
        }, { callId: String(exec.callId), signal, questionId: presentation.questionId }, activeGenerator);
        signal.throwIfAborted();
        if (presentationContext(exec.agent)?.questionId !== presentation.questionId) throw new Error("The card belongs to an earlier question and was discarded.");
        return JSON.parse(JSON.stringify(value));
      } finally { dispose?.(); }
    },
  });
}

export function apply(ctx: Context, config: Config = Config({})) {
  let settingsContext: Context | undefined;
  ctx.inject(["settings"], (child) => {
    settingsContext = child;
    child.effect(() => () => { settingsContext = undefined; });
  });
  useCustomSettingsPage(ctx);
  // Legacy `generationMode`, `baseUrl` and `apiToken` values are accepted by Config and never read.
  const service = new LittlePressService();
  ctx.provide(SERVICE_NAME, service);
  const widgets = () => service.widgetGenerator();
  const android = androidAnswerTransport(ctx);
  const locale = () => android?.locale() ?? (settingsContext ? automaticLocale(settingsContext) : "en");
  const answers = new AnswerHostController({
    isEnabled: () => Boolean(config.interactiveAnswers.get()),
    getCompiler: () => service.answerCompiler(),
    getLocale: locale,
    ...(android ? { onFrame: android.notify } : {}),
  });
  android?.register(answers);
  ctx.inject(["typert"], (child) => {
    registerAnswerRemoteService(child, answers);
  });
  const prepared = new WeakMap<Agent, (questionId: string) => WidgetToolValue | undefined>();
  const tool = createWidgetTool(widgets, (agent, questionId) => agent ? prepared.get(agent)?.(questionId) : undefined, locale);
  const registrations = new Map<Agent, () => Promise<void>>();
  const attach = (agent: Agent) => {
    if (registrations.has(agent)) return;
    const fork = agent.ctx.plugin({
      name: "littlepress-agent-widget",
      inject: ["tools", "sessionProjections"],
      // The tool appears only after the turn projection it reads has registered.
      async apply(agentCtx: Context) {
        prepared.set(
          agent,
          await installPresentation(
            agentCtx,
            agent,
            locale,
            () => widgets() !== undefined && !answers.isTurnEnabled(String(agent.session?.id ?? "")),
          ),
        );
        // Widget cards need a configured widget source (the LittlePress service component). DSH checks
        // `when` again for every step, so enabling or configuring that component applies from the next one.
        agentCtx.tools.register(tool, { when: () => widgets() !== undefined });
        attachAnswerHostToAgent(agentCtx, agent, answers);
      },
    });
    registrations.set(agent, async () => { await fork.dispose(); });
  };
  ctx.on("agent/created", ({ agent }) => { attach(agent); return undefined; });
  ctx.on("agent/disposed", ({ agent }) => { registrations.delete(agent); });
  for (const agent of ctx.agents.list()) attach(agent);
  ctx.effect(() => async () => {
    answers.dispose();
    await Promise.all([...registrations.values()].map((dispose) => dispose()));
    registrations.clear();
  });
}
