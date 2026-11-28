/**
 * Defensive Host-value validation helpers shared by Web answer renderers.
 *
 * Renderer layer: enforces ASCII-only hostnames (domain labels, IPv4, or bracketed IPv6; Unicode
 * hostnames are normalized to ASCII punycode by the compiler) while allowing Unicode scalars in
 * path, query, and fragment. Matches `ascii_https_url` in Python and the Compose/SwiftUI helpers,
 * verified against `ui-foundation/surface/contracts/fixtures/renderer/host-values.json`.
 */

export const MAX_HTTPS_URL_LENGTH = 2048;
export const MAX_STABLE_ID_LENGTH = 120;

const ASCII_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const IPV4_OCTET_RE = /^(?:0|[1-9][0-9]{0,2})$/;
const ENDS_IN_NUMBER_RE = /^(?:[0-9]+|0[xX][0-9A-Fa-f]*)$/;
const PORT_RE = /^[0-9]{1,5}$/;
const HEX_GROUP_RE = /^[0-9A-Fa-f]{1,4}$/;
const FORMAT_CHAR_RE = /^\p{Cf}$/u;
const FORBIDDEN_HOST_CHARS = new Set([
  " ", "\t", "\r", "\n", "\v", "\f", "|", "\\", "/", "?", "#", "@", "%",
  "[", "]", "<", ">", "\"", "'", "`", "{", "}", "^", "!", "$", "&",
  "(", ")", "*", "+", ",", ";", "=", "~", ":",
]);

function isControl(cp: number): boolean {
  return cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f);
}

function isDisallowedDisplayControl(cp: number): boolean {
  return isControl(cp) && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d;
}

function isWhitespace(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0b ||
    cp === 0x0c ||
    cp === 0x0d ||
    cp === 0x20 ||
    cp === 0x85 ||
    cp === 0xa0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x3000 ||
    cp === 0xfeff
  );
}

function isFormatChar(ch: string): boolean {
  return FORMAT_CHAR_RE.test(ch);
}

function scalarLength(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

function isValidIpv4Labels(labels: readonly string[]): boolean {
  return (
    labels.length === 4 &&
    labels.every((label) => IPV4_OCTET_RE.test(label) && Number(label) <= 255)
  );
}

function isValidIpv6(host: string): boolean {
  if (!host || host.includes("%")) return false;
  const halves = host.split("::");
  if (halves.length > 2) return false;
  const hasCompression = halves.length === 2;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = hasCompression && halves[1] ? halves[1].split(":") : [];
  let groups = 0;
  const checkGroups = (items: string[], allowEmbeddedIpv4: boolean): boolean => {
    for (let i = 0; i < items.length; i += 1) {
      const part = items[i];
      if (!part) return false;
      if (allowEmbeddedIpv4 && i === items.length - 1 && part.includes(".")) {
        if (!isValidIpv4Labels(part.split("."))) return false;
        groups += 2;
      } else {
        if (!HEX_GROUP_RE.test(part)) return false;
        groups += 1;
      }
    }
    return true;
  };
  if (!checkGroups(left, !hasCompression)) return false;
  if (hasCompression && !checkGroups(right, true)) return false;
  return hasCompression ? groups < 8 : groups === 8;
}

function isValidPort(port: string): boolean {
  return PORT_RE.test(port) && Number(port) <= 65535;
}

function isValidAsciiDomainOrIpv4(host: string): boolean {
  if (!host) return false;
  for (const ch of host) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0x80 || FORBIDDEN_HOST_CHARS.has(ch) || isControl(cp) || isWhitespace(cp)) return false;
  }
  const trimmed = host.endsWith(".") ? host.slice(0, -1) : host;
  if (!trimmed || trimmed.length > 253) return false;
  const labels = trimmed.split(".");
  if (labels.some((label) => label.length === 0)) return false;
  if (ENDS_IN_NUMBER_RE.test(labels[labels.length - 1])) {
    return isValidIpv4Labels(labels);
  }
  return labels.every((label) => ASCII_LABEL_RE.test(label));
}

const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const DATA_IMAGE_RE = /^data:image\/[A-Za-z0-9][A-Za-z0-9.+-]*(?:;[^,]*)?,.+/i;
const RASTER_LINK_DATA_RE = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp)(?:;[^,]*)?,.+/i;
const EXECUTABLE_LINK_SCHEMES = new Set(["javascript", "vbscript"]);
const DEFAULT_OPENABLE_LINK_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

function hasControlOrWhitespace(value: string): boolean {
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (isControl(cp) || isWhitespace(cp)) return true;
  }
  return false;
}

function hasControl(value: string): boolean {
  for (const ch of value) {
    if (isControl(ch.codePointAt(0)!)) return true;
  }
  return false;
}

function validHttpOrHttpsUrl(value: string, maxLen: number): string | null {
  if (value.length === 0 || scalarLength(value) > maxLen) return null;
  const lower = value.toLowerCase();
  const prefixLen = lower.startsWith("https://") ? 8 : lower.startsWith("http://") ? 7 : 0;
  if (prefixLen === 0 || value.startsWith("/", prefixLen)) return null;
  if (hasControlOrWhitespace(value)) return null;
  const rest = value.slice(prefixLen);
  let end = rest.length;
  for (const sep of ["/", "?", "#"]) {
    const idx = rest.indexOf(sep);
    if (idx !== -1 && idx < end) end = idx;
  }
  const authority = rest.slice(0, end);
  if (!authority || authority.includes("@") || authority.includes("\\")) return null;
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    if (close === -1) return null;
    const ipv6Host = authority.slice(1, close);
    if (!isValidIpv6(ipv6Host)) return null;
    const tail = authority.slice(close + 1);
    if (tail) {
      if (!tail.startsWith(":") || !isValidPort(tail.slice(1))) return null;
    }
    return value;
  }
  if (authority.includes("[") || authority.includes("]")) return null;
  const colon = authority.indexOf(":");
  let host = authority;
  if (colon !== -1) {
    if (authority.indexOf(":", colon + 1) !== -1) return null;
    host = authority.slice(0, colon);
    const port = authority.slice(colon + 1);
    if (!isValidPort(port)) return null;
  }
  if (!isValidAsciiDomainOrIpv4(host)) return null;
  return value;
}

export function isExecutableUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const stripped = value.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  if (stripped.startsWith("javascript:") || stripped.startsWith("vbscript:")) return true;
  if (stripped.startsWith("data:")) {
    return !DATA_IMAGE_RE.test(value.trim());
  }
  return false;
}

export function validImageUrl(value: unknown, maxLen: number = MAX_HTTPS_URL_LENGTH): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    return validHttpOrHttpsUrl(trimmed, maxLen);
  }
  if (lower.startsWith("data:image/")) {
    if (hasControl(trimmed)) return null;
    return DATA_IMAGE_RE.test(trimmed) ? trimmed : null;
  }
  return null;
}

/** Validates a Host-resolved `<img src>` value (e.g. from `images` or `imageLoader`). */
export function validResolvedImageSrc(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || hasControl(trimmed)) return null;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("javascript:") || lower.startsWith("vbscript:")) return null;
  if (lower.startsWith("data:")) {
    return DATA_IMAGE_RE.test(trimmed) ? trimmed : null;
  }
  if (lower.startsWith("blob:")) return trimmed;
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    return validHttpOrHttpsUrl(trimmed, MAX_HTTPS_URL_LENGTH);
  }
  if (!SCHEME_RE.test(trimmed)) return trimmed;
  return null;
}

/**
 * Validates any link URL that may be handed to the Host `actionHandler` or default opener.
 * Execution-layer safety: rejects `javascript:`, `vbscript:`, and non-raster `data:` (including
 * `data:text/html` and `data:image/svg+xml`) unconditionally. Safe raster `data:image/*` links
 * are allowed through to the Host `actionHandler` (never opened by the built-in default opener).
 */
export function validLinkUrl(value: unknown, maxLen: number = MAX_HTTPS_URL_LENGTH): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || hasControlOrWhitespace(trimmed)) return null;
  if (!SCHEME_RE.test(trimmed)) return null;
  const colon = trimmed.indexOf(":");
  const scheme = trimmed.slice(0, colon).toLowerCase();
  if (EXECUTABLE_LINK_SCHEMES.has(scheme)) return null;
  if (scheme === "data") {
    return RASTER_LINK_DATA_RE.test(trimmed) ? trimmed : null;
  }
  if (scalarLength(trimmed) > maxLen) return null;
  if (scheme === "http" || scheme === "https") {
    return validHttpOrHttpsUrl(trimmed, maxLen);
  }
  const rest = trimmed.slice(colon + 1);
  if (!rest) return null;
  return trimmed;
}

/** Whether the renderer's built-in default opener may open this URL when the Host declines. */
export function isDefaultOpenableLinkUrl(value: unknown, maxLen: number = MAX_HTTPS_URL_LENGTH): boolean {
  const safe = validLinkUrl(value, maxLen);
  if (!safe) return false;
  const scheme = safe.slice(0, safe.indexOf(":")).toLowerCase();
  return DEFAULT_OPENABLE_LINK_SCHEMES.has(scheme);
}

export function validHttpsUrl(value: unknown, maxLen: number = MAX_HTTPS_URL_LENGTH): string | null {
  if (typeof value !== "string" || value.length === 0 || scalarLength(value) > maxLen) return null;
  if (!value.startsWith("https://") || value.startsWith("https:///")) return null;
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (isControl(cp) || isWhitespace(cp)) return null;
  }
  const rest = value.slice(8);
  let end = rest.length;
  for (const sep of ["/", "?", "#"]) {
    const idx = rest.indexOf(sep);
    if (idx !== -1 && idx < end) end = idx;
  }
  const authority = rest.slice(0, end);
  if (!authority || authority.includes("@") || authority.includes("\\")) return null;
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    if (close === -1) return null;
    const ipv6Host = authority.slice(1, close);
    if (!isValidIpv6(ipv6Host)) return null;
    const tail = authority.slice(close + 1);
    if (tail) {
      if (!tail.startsWith(":") || !isValidPort(tail.slice(1))) return null;
    }
    return value;
  }
  if (authority.includes("[") || authority.includes("]")) return null;
  const colon = authority.indexOf(":");
  let host = authority;
  if (colon !== -1) {
    if (authority.indexOf(":", colon + 1) !== -1) return null;
    host = authority.slice(0, colon);
    const port = authority.slice(colon + 1);
    if (!isValidPort(port)) return null;
  }
  if (!isValidAsciiDomainOrIpv4(host)) return null;
  return value;
}

export function validDisplayText(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string" || value.length === 0 || scalarLength(value) > maxLen) return null;
  let hasVisible = false;
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (isDisallowedDisplayControl(cp)) return null;
    if (!isWhitespace(cp) && !isFormatChar(ch)) hasVisible = true;
  }
  return hasVisible ? value : null;
}

export function validStableId(value: unknown, maxLen: number = MAX_STABLE_ID_LENGTH): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  let count = 0;
  let firstCp = -1;
  let lastCp = -1;
  let firstCh = "";
  let lastCh = "";
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (isControl(cp)) return null;
    if (firstCp === -1) {
      firstCp = cp;
      firstCh = ch;
    }
    lastCp = cp;
    lastCh = ch;
    count += 1;
    if (count > maxLen) return null;
  }
  if (
    firstCp === -1 ||
    isWhitespace(firstCp) ||
    isFormatChar(firstCh) ||
    isWhitespace(lastCp) ||
    isFormatChar(lastCh)
  ) {
    return null;
  }
  return value;
}

export function nfcKey(value: string): string {
  return value.normalize("NFC");
}

export function hasDuplicateNfcIds(ids: Iterable<string>): boolean {
  const seen = new Set<string>();
  for (const item of ids) {
    const key = nfcKey(item);
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}
