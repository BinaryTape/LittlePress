import { isRecord } from "./serviceStream.ts";

export type ServiceModelSummary = {
  id: string;
  provider: string;
  model: string;
};

export type ServiceModelDefaults = {
  widget: string | null;
  report: string | null;
};

export type ServiceModelsReady = {
  kind: "ready";
  engine: "live" | "offline";
  models: ServiceModelSummary[];
  defaults: ServiceModelDefaults;
};

export type ServiceModelsFailure = {
  /** `unreachable`: nothing answered; `http`: the service answered with an error status;
   *  `invalid`: it answered with something this page cannot read. */
  reason: "unreachable" | "http" | "invalid";
  /** HTTP status when `reason` is `http`. */
  status?: number;
  /** The endpoint this page asked for, shown so a reader can tell which service is down. */
  endpoint: string;
};

export type ServiceModelsState =
  | { kind: "idle" }
  | { kind: "loading" }
  | ServiceModelsReady
  | { kind: "error"; failure: ServiceModelsFailure };

export type ServiceModelChoice = string | null;

/**
 * The engine and the model one formal request runs with, captured when it starts. `modelId` is
 * null only for a live run whose model is unknown, such as an old saved run with no model.
 */
export type ServiceRunIdentity =
  | { engine: "offline"; modelId: null }
  | { engine: "live"; modelId: string | null };

export const serviceModelsPath = "/api/service/models";

/** A model-catalog read that failed, carrying enough detail for the picker to explain it. */
export class ServiceModelsError extends Error {
  // Written out rather than as a constructor parameter property: Node's type stripping, which
  // the unit tests use, rejects parameter properties.
  readonly failure: ServiceModelsFailure;

  constructor(failure: ServiceModelsFailure) {
    super(`${failure.reason} ${failure.endpoint}`);
    this.name = "ServiceModelsError";
    this.failure = failure;
  }
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function readServiceModels(value: unknown): ServiceModelsReady {
  if (!isRecord(value) || (value.engine !== "live" && value.engine !== "offline") || !Array.isArray(value.models) || !isRecord(value.defaults)) {
    throw new Error("The generation service returned an invalid model catalog.");
  }
  const models = value.models.map((entry) => {
    if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id || typeof entry.provider !== "string" || typeof entry.model !== "string") {
      throw new Error("The generation service returned an invalid model catalog.");
    }
    return { id: entry.id, provider: entry.provider, model: entry.model };
  });
  const ids = new Set(models.map((entry) => entry.id));
  if (ids.size !== models.length || !nullableString(value.defaults.widget) || !nullableString(value.defaults.report)) {
    throw new Error("The generation service returned an invalid model catalog.");
  }
  for (const selected of [value.defaults.widget, value.defaults.report]) {
    if (selected !== null && !ids.has(selected)) {
      throw new Error("The generation service returned an invalid model catalog.");
    }
  }
  return {
    kind: "ready",
    engine: value.engine,
    models,
    defaults: { widget: value.defaults.widget, report: value.defaults.report },
  };
}

export async function loadServiceModels(
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
  signal?: AbortSignal,
): Promise<ServiceModelsReady> {
  let response: Response;
  try {
    response = await fetcher(serviceModelsPath, { headers: { Accept: "application/json" }, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    // This runs where the page can name the reason and the endpoint; the picker turns it into words.
    throw new ServiceModelsError({ reason: "unreachable", endpoint: serviceModelsPath });
  }
  if (!response.ok) {
    throw new ServiceModelsError({ reason: "http", status: response.status, endpoint: serviceModelsPath });
  }
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new ServiceModelsError({ reason: "invalid", endpoint: serviceModelsPath });
  }
  try {
    return readServiceModels(value);
  } catch {
    throw new ServiceModelsError({ reason: "invalid", endpoint: serviceModelsPath });
  }
}

export function serviceModelDefault(state: ServiceModelsState, product: "widget" | "report"): string | null {
  return state.kind === "ready" ? state.defaults[product] : null;
}

export function serviceModelChoiceValid(state: ServiceModelsState, choice: ServiceModelChoice): boolean {
  return choice === null || (state.kind === "ready" && state.models.some((entry) => entry.id === choice));
}

/**
 * Choosing the deployment default leaves `model` out of the request, and Cloud then runs the
 * catalog's default for the product, so that default is the model this run uses.
 */
export function serviceRunIdentity(state: ServiceModelsReady, choice: ServiceModelChoice, product: "widget" | "report"): ServiceRunIdentity {
  return state.engine === "offline"
    ? { engine: "offline", modelId: null }
    : { engine: "live", modelId: choice ?? state.defaults[product] };
}

/** Names written in capitals or with an inner capital, kept as their makers write them. */
const wordForms: Record<string, string> = { gpt: "GPT", glm: "GLM", deepseek: "DeepSeek", openai: "OpenAI", xai: "xAI", ai: "AI" };

/**
 * A short name for a model: "gemini/gemini-3.8-flash" becomes "Gemini 3.8 Flash". The models
 * endpoint gives only the ID, the provider and the provider's model name, so the name is made
 * from the last part of the model name: words split at "-" and "_", each capitalised, version
 * numbers kept as they are, and a split version ("4-5") joined back with a dot. The full ID stays
 * under the name in the list and in the field's tooltip.
 */
/**
 * The model's own short id, such as `gemini-3.8-flash`: the last part of its provider name. The
 * composer shows this (decided 2026-10-24), the same way the run facts name the model.
 */
export function modelIdName(model: Pick<ServiceModelSummary, "id" | "model">): string {
  const parts = (model.model || model.id).split("/").filter(Boolean);
  return parts[parts.length - 1] ?? model.id;
}

export function modelShortName(model: Pick<ServiceModelSummary, "id" | "model">): string {
  const parts = (model.model || model.id).split("/").filter(Boolean);
  const source = parts[parts.length - 1] ?? model.id;
  const words: string[] = [];
  for (const word of source.split(/[-_\s]+/).filter(Boolean)) {
    const previous = words[words.length - 1];
    if (/^\d{1,2}$/.test(word) && previous !== undefined && /^\d{1,2}(\.\d{1,2})*$/.test(previous)) {
      words[words.length - 1] = `${previous}.${word}`;
      continue;
    }
    words.push(wordForms[word.toLowerCase()] ?? (/^[a-z]/.test(word) ? word[0]!.toUpperCase() + word.slice(1) : word));
  }
  return words.join(" ") || model.id;
}
