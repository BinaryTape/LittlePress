// Request checks for the Streamable HTTP transport: Host and Origin allowlists (DNS-rebinding
// protection) and a body size cap.
import type { IncomingMessage } from "node:http";

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** The most a request body may hold. A card is far below this; the cap keeps one request from filling memory. */
export const MAX_BODY_BYTES = 512 * 1024;

export interface HttpPolicy {
  /** Host names (without port) the `Host` header may name, beyond the local ones. */
  hosts: ReadonlySet<string>;
  /** Exact origins (`https://host[:port]`) a browser may call from, beyond local ones. */
  origins: ReadonlySet<string>;
}

const list = (value: string | undefined): string[] =>
  (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);

/**
 * The policy from `LITTLEPRESS_MCP_ALLOWED_HOSTS` (host names, for example a tunnel's) and
 * `LITTLEPRESS_MCP_ALLOWED_ORIGINS` (exact origins). Local host names are always allowed.
 */
export function httpPolicy(env: NodeJS.ProcessEnv = process.env): HttpPolicy {
  return {
    hosts: new Set(list(env.LITTLEPRESS_MCP_ALLOWED_HOSTS).map((host) => host.toLowerCase())),
    origins: new Set(list(env.LITTLEPRESS_MCP_ALLOWED_ORIGINS).map((origin) => origin.replace(/\/$/u, "").toLowerCase())),
  };
}

function hostnameOf(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  return value.replace(/:\d+$/u, "");
}

/** Whether the `Host` header names this server: a local name, or one the policy lists. */
export function hostAllowed(host: string | undefined, policy: HttpPolicy): boolean {
  if (!host) return false;
  const name = hostnameOf(host);
  return LOCAL_HOSTNAMES.has(name) || policy.hosts.has(name);
}

/**
 * The origin to reflect in `Access-Control-Allow-Origin`, or `null` when the request must be
 * refused. A request without `Origin` (not from a browser) passes with nothing to reflect.
 */
export function allowedOrigin(origin: string | undefined, policy: HttpPolicy): string | null | undefined {
  if (origin === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const normalized = url.origin.toLowerCase();
  if (LOCAL_HOSTNAMES.has(url.hostname.toLowerCase()) || policy.origins.has(normalized)) return url.origin;
  return null;
}

export class BodyTooLarge extends Error {}

/** The request body parsed as JSON, or `undefined` when there is none; throws `BodyTooLarge` past the cap. */
export async function readJsonBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > limit) throw new BodyTooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new BodyTooLarge();
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
