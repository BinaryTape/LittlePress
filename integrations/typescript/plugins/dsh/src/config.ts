import Schema from "@deepseek-ai/schemastery";

/** Validate an API address without echoing its contents in an error. */
export function apiBaseUrl(value: string): string {
  const baseUrl = value?.trim();
  if (!baseUrl) return value;
  let url: URL;
  try { url = new URL(baseUrl); } catch {
    throw new Error("LittlePress API URL must be an HTTP or HTTPS address.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("LittlePress API URL must be an HTTP or HTTPS address without credentials, query parameters or a fragment.");
  }
  return baseUrl.replace(/\/+$/u, "");
}

const apiUrlField = () => Schema.string().pattern(/^\s*(?:https?:\/\/[^/\s@?#]+(?:\/[^\s?#]*)?)?\s*$/iu);

/** DSH persists volatile fields and redacts the secret before sending settings to clients. */
export const ServerConfig = Schema.object({
  baseUrl: apiUrlField()
    .description("API URL, for example http://127.0.0.1:8080.")
    .volatile(),
  apiToken: Schema.string().role("secret")
    .description("API token.")
    .volatile(),
});
export type ServerConfig = ReturnType<typeof ServerConfig>;

/**
 * The core component's settings. `generationMode`, `baseUrl` and `apiToken` are legacy keys from the
 * single-component plugin: they are still accepted so saved profiles load, and are otherwise ignored.
 * Which producer components are enabled now decides how cards are made.
 */
export const Config = Schema.object({
  interactiveAnswers: Schema.boolean().default(true)
    .description("Render interactive LP-MDX answers in place.")
    .volatile(),
  generationMode: Schema.union(["dsh", "server"])
    .description("Legacy, ignored: enable the DSH model or the LittlePress service component instead.")
    .hidden(),
  baseUrl: Schema.string()
    .description("Legacy, ignored: set the API URL on the LittlePress service component.")
    .hidden(),
  apiToken: Schema.string().role("secret")
    .description("Legacy, ignored: set the API token on the LittlePress service component.")
    .hidden(),
});
export type Config = ReturnType<typeof Config>;

/** Plain Host options for the server component. */
export interface ApiConfig {
  baseUrl?: string;
  apiToken?: string;
}
