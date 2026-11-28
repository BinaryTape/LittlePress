import type { ProviderEntry } from "@littlepress/playground-contracts/contracts";

/**
 * The Playground service is reached on the page's own origin: `/api/*` is forwarded to it by the
 * Vite dev server locally (vite.config.ts) and by the reverse proxy in front of the app online, so
 * the browser's sign-in cookie goes with every request.
 */
export const apiBaseUrl = "";

export function pretty(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

export function formatApiErrorDetail(detail: unknown): string | null {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    const validationItems = detail
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const message = "msg" in item && typeof item.msg === "string" ? item.msg : null;
        const location =
          "loc" in item && Array.isArray(item.loc) ? item.loc.map((part: unknown) => String(part)).join(".") : null;
        if (!message) return pretty(item);
        return location ? `${location}: ${message}` : message;
      })
      .filter((item): item is string => Boolean(item));
    if (validationItems.length > 0) return validationItems.join("\n");
  }
  if (detail && typeof detail === "object") return pretty(detail);
  return null;
}

export async function readApiError(response: Response): Promise<string> {
  const prefix = `${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;

  try {
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const payload = (await response.json()) as { detail?: unknown; error_type?: string };
      const detail = formatApiErrorDetail(payload.detail);
      const typeSuffix = payload.error_type ? ` [${payload.error_type}]` : "";
      return detail ? `${prefix}${typeSuffix}: ${detail}` : `Request failed: ${prefix}${typeSuffix}`;
    }

    const text = (await response.text()).trim();
    return text ? `${prefix}: ${text}` : `Request failed: ${prefix}`;
  } catch {
    return `Request failed: ${prefix}`;
  }
}

export async function postJson<TRequest, TResponse>(path: string, body: TRequest, signal?: AbortSignal): Promise<TResponse> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    throw new Error(await readApiError(response));
  }
  return (await response.json()) as TResponse;
}

export async function getJson<TResponse>(path: string): Promise<TResponse> {
  const response = await fetch(`${apiBaseUrl}${path}`);
  if (!response.ok) {
    throw new Error(await readApiError(response));
  }
  return (await response.json()) as TResponse;
}

/** The backend sends this engine's label in English only; every other provider label is a proper noun (Gemini, OpenAI, …) that stays as-is. */
export function providerDisplayLabel(provider: Pick<ProviderEntry, "kind" | "label">, t: (english: string, chinese: string) => string): string {
  return provider.kind === "offline" ? t("Engine (offline)", "离线引擎") : provider.label;
}
