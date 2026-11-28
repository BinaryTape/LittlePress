import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ToolCallId } from "@deepseek-ai/dsh-llm";
import type { ResolvedToolSet } from "@deepseek-ai/dsh-tools";

export type SingleCall = { callId: ToolCallId; name: string; arguments: unknown; signal: AbortSignal; agent?: Agent; toolSet?: ResolvedToolSet };

/** Run one call through DSH's batch executor, as a model step with a single tool call would. */
export async function executeOne(ctx: Context, call: SingleCall) {
  const batch = await ctx.tools.execute({
    ...(call.agent ? { agent: call.agent } : {}),
    ...(call.toolSet ? { toolSet: call.toolSet } : {}),
    signal: call.signal,
    calls: [{ type: "tool-call", id: call.callId, name: call.name, arguments: JSON.stringify(call.arguments) }],
  });
  return batch.results[0]!.result;
}

/** Admit tools for one step as the agent loop does, so conditional registrations are decided. */
export function stepTools(agent: Agent, signal = new AbortController().signal): Promise<ResolvedToolSet> {
  return agent.ctx.tools.resolve({ agent, modelSelection: { provider: "test", model: "test" } as never, signal });
}

/** Let asynchronous plugin setup, such as projection registration, finish. */
export async function settle(turns = 20): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

import * as core from "../src/tool.js";
import * as local from "../src/local.js";
import * as server from "../src/server.js";

/** Install bundle components the way DSH composes them: producers inject the core's service. */
export function installComponents(ctx: Context, options: { core?: core.Config; local?: boolean; server?: server.Config }) {
  const coreConfig = options.core ?? core.Config({});
  const forks = {
    core: ctx.plugin({ name: core.name, inject: core.inject, apply: (child: Context) => core.apply(child, coreConfig) }),
    local: options.local ? ctx.plugin({ name: local.name, inject: local.inject, apply: (child: Context) => local.apply(child) }) : undefined,
    server: options.server ? ctx.plugin({ name: server.name, inject: server.inject, apply: (child: Context) => server.apply(child, options.server) }) : undefined,
  };
  return forks;
}
