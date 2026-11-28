import type { ChatHistoryEntry, WidgetScenario } from "./chatPlaygroundTypes";
import { inPresetOrder, widgetPresetOrder } from "../../presetOrder.ts";
import { withPlaygroundSampleImages } from "./sampleImages.ts";

export const CHAT_WIDGET_PRESET_CATALOG_URL = "/presets/chat-widget/catalog.json";

export type ChatWidgetPresetCatalog = {
  version: 1;
  providerId: string;
  model: string;
  generatedAt: string;
  scenarios: WidgetScenario[];
  entries: ChatHistoryEntry[];
};

let catalogRequest: Promise<ChatWidgetPresetCatalog> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nullableText(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function observedTiming(value: unknown): number | null {
  if (!isRecord(value)) throw new Error("The baked Chat Widget preset catalog contains an invalid timing.");
  const observed = value.observedTotalMs;
  if (observed !== null && (typeof observed !== "number" || !Number.isFinite(observed))) {
    throw new Error("The baked Chat Widget preset catalog contains an invalid timing.");
  }
  return observed as number | null;
}

export function parseChatWidgetPresetCatalog(value: unknown): ChatWidgetPresetCatalog {
  if (!isRecord(value) || value.version !== 1 || typeof value.providerId !== "string"
    || typeof value.model !== "string" || typeof value.generatedAt !== "string"
    || !Array.isArray(value.scenarios) || !Array.isArray(value.entries)) {
    throw new Error("The baked Chat Widget preset catalog has an invalid header.");
  }

  const scenarioIds = new Set<string>();
  for (const scenario of value.scenarios) {
    if (!isRecord(scenario) || typeof scenario.id !== "string" || !scenario.id
      || typeof scenario.prompt !== "string" || !isRecord(scenario.request)
      || typeof scenario.request.question !== "string" || !scenario.request.question.trim()) {
      throw new Error("The baked Chat Widget preset catalog contains an invalid scenario.");
    }
    scenarioIds.add(scenario.id);
  }

  const entries: ChatHistoryEntry[] = [];
  for (const entry of value.entries) {
    // The header provider is the catalog's default, not a rule every entry obeys: a
    // scenario added after the paid bake carries providerId "deterministic" instead, and
    // the card names whichever engine actually produced it.
    if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id
      || typeof entry.scenarioId !== "string" || !scenarioIds.has(entry.scenarioId)
      || typeof entry.title !== "string" || typeof entry.userMessage !== "string"
      || typeof entry.createdAt !== "string" || typeof entry.footprint !== "string"
      || typeof entry.styleRef !== "string" || typeof entry.providerId !== "string"
      || !entry.providerId || !isRecord(entry.timing)) {
      throw new Error("The baked Chat Widget preset catalog contains an invalid result.");
    }
    if (!isRecord(entry.artifact) || !nullableText(entry.model) || !isRecord(entry.presentation)) {
      throw new Error("The baked Chat Widget preset catalog contains an invalid public result.");
    }
    entries.push({
      ...(entry as unknown as ChatHistoryEntry),
      model: entry.model,
      simulation: null,
      timing: {
        toolSimulationMs: null,
        littlePressMs: null,
        observedTotalMs: observedTiming(entry.timing),
      },
    });
  }

  // The list and the switcher follow the Playground's display order, not the bake order.
  const scenarios = inPresetOrder(value.scenarios as WidgetScenario[], widgetPresetOrder, (scenario) => scenario.id);
  // Sample photos are shown from the Playground's own copy (sampleImages.ts).
  return { ...(value as unknown as ChatWidgetPresetCatalog), scenarios, entries: entries.map(withPlaygroundSampleImages) };
}

/** Share one static catalog request across mounts during this browser session. */
export function loadChatWidgetPresetCatalog(): Promise<ChatWidgetPresetCatalog> {
  catalogRequest ??= fetch(CHAT_WIDGET_PRESET_CATALOG_URL, {
    headers: { Accept: "application/json" },
  }).then(async (response) => {
    if (!response.ok) throw new Error(`Baked Chat Widget presets unavailable (${response.status}).`);
    return parseChatWidgetPresetCatalog(await response.json());
  });
  return catalogRequest;
}
