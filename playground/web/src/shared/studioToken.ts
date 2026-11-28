// Token-authenticated deployments use an HttpOnly cookie for browser requests and EventSource.
export const UNLOCK_PATH = "/api/studio/unlock";

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export type UnlockResult = "unlocked" | "wrong" | "not_configured" | "failed";

let locked = false;
const listeners = new Set<() => void>();
function setLocked(next: boolean) {
  if (locked === next) return;
  locked = next;
  for (const listener of listeners) listener();
}
/** Whether the page is waiting for the token, for `useSyncExternalStore`. */
export const studioTokenRequired = () => locked;
export function subscribeStudioToken(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Shows the prompt when the service requires a token. */
export function requireStudioToken() {
  setLocked(true);
}

/** Whether a response refuses a request for want of the token. Reads a clone; the body stays unread. */
export async function isTokenRefusal(response: Response): Promise<boolean> {
  if (response.status !== 401 && response.status !== 403) return false;
  try {
    const payload: unknown = await response.clone().json();
    const error = payload && typeof payload === "object" ? (payload as Record<string, unknown>).error : null;
    const code = error && typeof error === "object" ? (error as Record<string, unknown>).code : null;
    return code === "token_required" || code === "token_not_configured";
  } catch {
    return false;
  }
}

function sameOriginApi(input: RequestInfo | URL, origin: string): boolean {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  try {
    const url = new URL(raw, origin);
    return url.origin === origin && (url.pathname === "/api" || url.pathname.startsWith("/api/"));
  } catch {
    return false;
  }
}

/**
 * Watches same-origin API requests for the service's token-required response.
 * Returns a function that restores the original `fetch`.
 */
export function watchStudioToken(
  target: { fetch: typeof fetch; location: { origin: string } },
  onRefused: () => void,
): () => void {
  const original = target.fetch;
  const watched: typeof fetch = async (input, init) => {
    const response = await original.call(target, input, init);
    if ((response.status === 401 || response.status === 403) && sameOriginApi(input, target.location.origin) && await isTokenRefusal(response)) onRefused();
    return response;
  };
  target.fetch = watched;
  return () => { if (target.fetch === watched) target.fetch = original; };
}

/** Sends the token to the service, which sets the cookie when it is right. */
export async function unlockStudio(fetcher: Fetcher, token: string): Promise<UnlockResult> {
  try {
    const response = await fetcher(UNLOCK_PATH, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: token.trim() }),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return "unlocked";
    if (response.status === 401) return "wrong";
    if (response.status === 403) return "not_configured";
    return "failed";
  } catch {
    return "failed";
  }
}

// Install before the page makes its first request.
if (typeof window !== "undefined") watchStudioToken(window, requireStudioToken);
