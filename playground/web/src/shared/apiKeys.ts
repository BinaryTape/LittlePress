/*
 * The studio's provider keys (Settings → API keys), read through the Playground service's
 * `/api/settings/keys`, which relays to the generation service (`/internal/local-keys`).
 *
 * Each provider has a list of keys: the one `.env`, the terminal or the secrets directory
 * supplies (read-only here) and any saved through this page; exactly one is selected. The page
 * never receives a key, only its last four characters. While a page shows the keys the store
 * reads them again every few seconds, so an edited `.env` appears without a reload; `revision`
 * changes whenever the keys or the chat endpoint changed, and pages that list models load them
 * again (`useApiKeysRevision`).
 *
 * Started any other way than `./scripts/dev.sh`, the service answers `{"available": false}`.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";

export const apiKeysPath = "/api/settings/keys";
/** How often a page that shows the keys reads them again, in milliseconds. */
export const API_KEYS_POLL_MS = 3000;

export type KeyOrigin = "environment" | "env_file" | "secrets_dir" | "saved";

export type KeyHealthStatus =
  | "ok"
  | "rejected"
  | "quota"
  | "rate_limited"
  | "no_listing"
  | "unreachable"
  | "no_endpoint"
  | "unsupported";

/** What a provider said about one key the last time this process asked it. */
export type KeyHealth = {
  status: KeyHealthStatus;
  modelCount: number | null;
  message: string | null;
  checkedAt: string | null;
};

/** A chat endpoint: where it is and which models it runs. Its key is never part of a listing. */
export type EndpointFields = {
  baseUrl: string;
  model: string;
  reportModel: string | null;
  reasoningEffort: string | null;
};

export type ApiKeyEntry = {
  id: string;
  /** The provider this key belongs to; the listing groups keys, and a row needs both. */
  provider: string;
  origin: KeyOrigin;
  location: string | null;
  label: string | null;
  hint: string | null;
  createdAt: string | null;
  selected: boolean;
  /** Null until the key was tested; the studio asks once per key, not on every poll. */
  health: KeyHealth | null;
  /** For the chat endpoint (`model`): where it is and which models it runs. */
  endpoint: EndpointFields | null;
};

export type ProviderKeys = { provider: string; keys: ApiKeyEntry[] };

export type ApiKeysReady = {
  kind: "ready";
  revision: number;
  providers: ProviderKeys[];
  /** The models the chat endpoint exposes: its Widget model, then its Report model. */
  endpointModels: string[];
  /** Whether the endpoint in use is the one in `.env` or one saved in this studio. */
  endpointSource: "environment" | "selected";
  error: string | null;
};

export type ApiKeysState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error" }
  | ApiKeysReady;

export type ApiKeyChange = { ok: true } | { ok: false; message: string | null };

/** The answer to "does this key work", and the listing that now carries it. */
export type ApiKeyTest = { ok: true; health: KeyHealth } | { ok: false; message: string | null };

const HEALTH_STATUSES = new Set<KeyHealthStatus>([
  "ok", "rejected", "quota", "rate_limited", "no_listing", "unreachable", "no_endpoint", "unsupported",
]);

export const PROVIDER_NAMES: Record<string, string> = {
  model: "Chat endpoint",
};

const ORIGINS = new Set<KeyOrigin>(["environment", "env_file", "secrets_dir", "saved"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const optionalString = (value: unknown): string | null => (typeof value === "string" ? value : null);

function readHealth(value: unknown): KeyHealth | null {
  if (!isRecord(value) || !HEALTH_STATUSES.has(value.status as KeyHealthStatus)) return null;
  return {
    status: value.status as KeyHealthStatus,
    modelCount: typeof value.model_count === "number" ? value.model_count : null,
    message: optionalString(value.message),
    checkedAt: optionalString(value.checked_at),
  };
}

function readEndpoint(value: unknown): EndpointFields | null {
  if (!isRecord(value) || typeof value.base_url !== "string" || typeof value.model !== "string") return null;
  return {
    baseUrl: value.base_url,
    model: value.model,
    reportModel: optionalString(value.report_model),
    reasoningEffort: optionalString(value.reasoning_effort),
  };
}

/** An endpoint as the service takes it; blank optional fields are left out. */
export function endpointBody(endpoint: EndpointFields): Record<string, string> {
  return {
    base_url: endpoint.baseUrl.trim(),
    model: endpoint.model.trim(),
    ...(endpoint.reportModel?.trim() ? { report_model: endpoint.reportModel.trim() } : {}),
    ...(endpoint.reasoningEffort?.trim() ? { reasoning_effort: endpoint.reasoningEffort.trim() } : {}),
  };
}

/** The relay's answer as page state; throws on anything else. */
export function readApiKeys(value: unknown): ApiKeysReady | { kind: "unavailable" } {
  if (!isRecord(value)) throw new Error("invalid key listing");
  if (value.available === false) return { kind: "unavailable" };
  if (typeof value.revision !== "number" || !Array.isArray(value.providers) || !isRecord(value.endpoint)) {
    throw new Error("invalid key listing");
  }
  const providers = value.providers.map((item): ProviderKeys => {
    if (!isRecord(item) || typeof item.provider !== "string" || !Array.isArray(item.keys)) throw new Error("invalid key listing");
    return {
      provider: item.provider,
      keys: item.keys.map((key): ApiKeyEntry => {
        if (!isRecord(key) || typeof key.id !== "string" || !ORIGINS.has(key.origin as KeyOrigin) || typeof key.selected !== "boolean") {
          throw new Error("invalid key listing");
        }
        return {
          id: key.id,
          provider: item.provider as string,
          origin: key.origin as KeyOrigin,
          location: optionalString(key.location),
          label: optionalString(key.label),
          hint: optionalString(key.hint),
          createdAt: optionalString(key.created_at),
          selected: key.selected,
          health: readHealth(key.health),
          endpoint: readEndpoint(key.endpoint),
        };
      }),
    };
  });
  const models = Array.isArray(value.endpoint.models)
    ? value.endpoint.models.filter((model): model is string => typeof model === "string")
    : [];
  return {
    kind: "ready",
    revision: value.revision,
    providers,
    endpointModels: models,
    endpointSource: value.endpoint.source === "selected" ? "selected" : "environment",
    error: optionalString(value.error),
  };
}

/** Whether any provider has a key: without one, live generation cannot run. */
export function hasAnyKey(state: ApiKeysState): boolean {
  return state.kind === "ready" && state.providers.some((item) => item.keys.length > 0);
}

/** Whether the configured chat endpoint exposes models: without one, nothing generates live. */
export function hasLiveModels(state: ApiKeysState): boolean {
  return state.kind === "ready" && state.endpointModels.length > 0;
}

/**
 * The selected key of each provider, by what the provider said about it. A key stays "unchecked"
 * until it is tested, and an unchecked key proves nothing: saving a key says nothing about
 * whether the provider accepts it.
 */
export function selectedKeyHealth(state: ApiKeysState): {
  ok: number;
  refused: number;
  unchecked: number;
  message: string | null;
} {
  const answer = { ok: 0, refused: 0, unchecked: 0, message: null as string | null };
  if (state.kind !== "ready") return answer;
  for (const provider of state.providers) {
    const selected = provider.keys.find((entry) => entry.selected);
    if (!selected) continue;
    if (selected.health === null) answer.unchecked += 1;
    else if (selected.health.status === "ok") answer.ok += 1;
    else {
      answer.refused += 1;
      answer.message ??= selected.health.message;
    }
  }
  return answer;
}

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
type Timers = {
  setInterval: (callback: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
};

export function createApiKeysStore({ fetcher, timers, visible = () => true, now = () => Date.now() }: {
  fetcher: Fetcher;
  timers: Timers;
  visible?: () => boolean;
  /** Clock for `syncedAt`, in milliseconds. */
  now?: () => number;
}) {
  let state: ApiKeysState = { kind: "loading" };
  const listeners = new Set<() => void>();
  let watchers = 0;
  let poll: unknown = null;
  let reading: Promise<void> | null = null;
  let syncedAt: number | null = null;
  //: When the keys or the endpoint's models last *changed* (`revision`), not when the page last read them.
  //: The page reads every few seconds to follow `.env`, and a counter of those reads looks like
  //: a file that keeps changing.
  let changedAt: number | null = null;

  function set(next: ApiKeysState) {
    if (next.kind === "ready" && state.kind === "ready" && next.revision !== state.revision) {
      changedAt = now();
    }
    if (next.kind === "ready" && state.kind === "ready" && JSON.stringify(next) === JSON.stringify(state)) return;
    if (next.kind === state.kind && next.kind !== "ready") return;
    state = next;
    for (const listener of listeners) listener();
  }

  function refresh(): Promise<void> {
    if (reading) return reading;
    reading = (async () => {
      try {
        const response = await fetcher(apiKeysPath, { headers: { Accept: "application/json" }, cache: "no-store" });
        if (!response.ok) {
          // A static build or another server: no key settings here.
          set(response.status === 404 ? { kind: "unavailable" } : { kind: "error" });
          return;
        }
        set(readApiKeys(await response.json()));
        syncedAt = now();
      } catch {
        set({ kind: "error" });
      } finally {
        reading = null;
      }
    })();
    return reading;
  }

  async function change(path: string, init: RequestInit): Promise<ApiKeyChange> {
    let response: Response;
    try {
      response = await fetcher(path, {
        ...init,
        headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}) },
      });
    } catch {
      return { ok: false, message: null };
    }
    let value: unknown = null;
    try {
      value = await response.json();
    } catch {
      // The message below covers it.
    }
    if (!response.ok) {
      return { ok: false, message: isRecord(value) ? optionalString(value.detail) : null };
    }
    try {
      set(readApiKeys(value));
      syncedAt = now();
    } catch {
      void refresh();
    }
    return { ok: true };
  }

  function tick() {
    if (visible()) void refresh();
  }

  return {
    getSnapshot: () => state,
    /** When the keys were last read successfully (ms). */
    syncedAt: () => syncedAt,
    /** When the keys or the endpoint's models last changed (ms); null until something does. */
    changedAt: () => changedAt,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh,
    /** Read the keys now and every `API_KEYS_POLL_MS` until the returned function is called. */
    watch(): () => void {
      watchers += 1;
      if (watchers === 1) {
        void refresh();
        poll = timers.setInterval(tick, API_KEYS_POLL_MS);
      }
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        watchers -= 1;
        if (watchers === 0 && poll !== null) {
          timers.clearInterval(poll);
          poll = null;
        }
      };
    },
    /** Save a key; for the chat endpoint (`model`), the whole endpoint with it. */
    add(provider: string, value: string, label: string, endpoint?: EndpointFields): Promise<ApiKeyChange> {
      return change(apiKeysPath, {
        method: "POST",
        body: JSON.stringify({
          provider,
          value,
          ...(label.trim() ? { label: label.trim() } : {}),
          ...(endpoint ? { endpoint: endpointBody(endpoint) } : {}),
        }),
      });
    },
    select(provider: string, id: string): Promise<ApiKeyChange> {
      return change(`${apiKeysPath}/${encodeURIComponent(provider)}/selected`, { method: "PUT", body: JSON.stringify({ id }) });
    },
    remove(id: string): Promise<ApiKeyChange> {
      return change(`${apiKeysPath}/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    /** Ask the provider whether it accepts one listed key, or a value that is not saved yet. */
    async test(
      provider: string,
      target: { id: string } | { value: string },
      endpoint?: EndpointFields,
    ): Promise<ApiKeyTest> {
      let response: Response;
      try {
        response = await fetcher(`${apiKeysPath}/test`, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ provider, ...target, ...(endpoint ? { endpoint: endpointBody(endpoint) } : {}) }),
        });
      } catch {
        return { ok: false, message: null };
      }
      let value: unknown = null;
      try {
        value = await response.json();
      } catch {
        // The message below covers it.
      }
      if (!response.ok) return { ok: false, message: isRecord(value) ? optionalString(value.detail) : null };
      const health = isRecord(value) ? readHealth(value.probe) : null;
      if (health === null) return { ok: false, message: null };
      // The answer arrives with the listing it belongs to, so the row that shows it is the one
      // the service just wrote, not the one this tab read a few seconds ago.
      try {
        if (isRecord(value) && isRecord(value.listing)) set(readApiKeys({ available: true, ...value.listing }));
        else void refresh();
      } catch {
        void refresh();
      }
      syncedAt = now();
      return { ok: true, health };
    },
  };
}

export type ApiKeysStore = ReturnType<typeof createApiKeysStore>;

export const apiKeys: ApiKeysStore = createApiKeysStore({
  fetcher: (input, init) => window.fetch(input, init),
  timers: {
    setInterval: (callback, ms) => window.setInterval(callback, ms),
    clearInterval: (handle) => window.clearInterval(handle as number),
  },
  visible: () => typeof document === "undefined" || document.visibilityState === "visible",
});

/** The keys, read again every few seconds while the calling component is shown. */
export function useApiKeys(store: ApiKeysStore = apiKeys): ApiKeysState {
  useEffect(() => store.watch(), [store]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/**
 * Calls `reload` when the keys or the endpoint's models change after the page first read them: a
 * page that lists models loads them again, so a key saved in Settings or an edited `.env` shows
 * up in its model picker.
 */
export function useReloadOnKeyChange(reload: () => void, store: ApiKeysStore = apiKeys) {
  const state = useApiKeys(store);
  const revision = state.kind === "ready" ? state.revision : null;
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (revision === null) return;
    const previous = seen.current;
    seen.current = revision;
    if (previous !== null && previous !== revision) reload();
  }, [revision, reload]);
}

/**
 * Whether a tested key needs no fixing: it works, or nothing could tell (no endpoint to ask yet,
 * no check for this provider). Everything else is something the developer has to act on.
 */
export function keyAccepted(health: Pick<KeyHealth, "status">): boolean {
  return health.status === "ok" || health.status === "no_endpoint" || health.status === "unsupported";
}
