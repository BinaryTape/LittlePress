import type { Context } from "@deepseek-ai/cordis";
import { CloudAnswerCompiler, CloudGenerator } from "@littlepress/harness-integrations/cloud";
import type { Generator } from "@littlepress/ui-foundation-contracts";
import { apiBaseUrl, ServerConfig, type ApiConfig } from "./config.js";
import { SERVICE_NAME, useCustomSettingsPage } from "./service.js";

/**
 * The LittlePress service component: a LittlePress API compiles answers and generates widget cards.
 * It outranks DSH model, so when both components are on and an API URL is set, the server wins.
 */
export const name = "littlepress-server";
export const inject = [SERVICE_NAME];
export const Config = ServerConfig;
export type Config = ServerConfig;
export const SERVER_PRIORITY = 100;

/** Credentials stay in the DSH Host; the Client receives only saved artifacts. */
export function configuredGenerator(config: ApiConfig): Generator | undefined {
  const baseUrl = config.baseUrl?.trim() || process.env.LITTLEPRESS_API_BASE_URL?.trim();
  const apiToken = config.apiToken?.trim() || process.env.LITTLEPRESS_API_TOKEN?.trim();
  if (!baseUrl || !apiToken) return undefined;
  return new CloudGenerator({ baseUrl: apiBaseUrl(baseUrl), apiToken });
}

/**
 * Settings can hold a URL the client refuses (an out-of-range port, say). Such a source counts as
 * unavailable, so tool resolution, ordinary replies and DSH model carry on.
 */
function unlessInvalid<T>(create: () => T): T | undefined {
  try {
    return create();
  } catch {
    return undefined;
  }
}

/** Answer compilation uses the configured API URL; an API token is forwarded when configured. */
export function configuredAnswerCompiler(config: ApiConfig): CloudAnswerCompiler | undefined {
  const baseUrl = config.baseUrl?.trim() || process.env.LITTLEPRESS_API_BASE_URL?.trim();
  if (!baseUrl) return undefined;
  const apiToken = config.apiToken?.trim() || process.env.LITTLEPRESS_API_TOKEN?.trim() || undefined;
  return new CloudAnswerCompiler({
    baseUrl: apiBaseUrl(baseUrl),
    ...(apiToken ? { apiToken } : {}),
  });
}

export function apply(ctx: Context, config: Config = Config({})) {
  useCustomSettingsPage(ctx);
  const current = (): ApiConfig => ({ baseUrl: config.baseUrl.get(), apiToken: config.apiToken.get() });
  // One compiler per URL and token, so its authoring-guide cache survives between turns.
  let cachedKey: string | undefined;
  let cached: CloudAnswerCompiler | undefined;
  const answers = () => {
    const { baseUrl, apiToken } = current();
    const key = `${baseUrl?.trim() || process.env.LITTLEPRESS_API_BASE_URL?.trim() || ""}\0${apiToken?.trim() || process.env.LITTLEPRESS_API_TOKEN?.trim() || ""}`;
    if (cachedKey !== key) {
      cached = unlessInvalid(() => configuredAnswerCompiler(current()));
      cachedKey = key;
    }
    return cached;
  };
  ctx.effect(() => ctx.littlepress.register({
    id: name,
    priority: SERVER_PRIORITY,
    answers,
    widgets: () => unlessInvalid(() => configuredGenerator(current())),
  }));
}
