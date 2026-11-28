/**
 * Shared validation helpers for pre-compile Host-supplied URLs, display text, and stable IDs.
 *
 * Pre-compile contract entry (`AnswerCompileRequest`): accepts valid ASCII or Unicode domain
 * hostnames matching `littlepress_foundation.contracts.host_values.https_url` (which normalizes
 * Unicode hostnames to ASCII punycode in compiled artifacts). Cross-platform conformance cases
 * live in `ui-foundation/surface/contracts/fixtures/renderer/host-values.json`.
 */

export const MAX_HTTPS_URL_LENGTH = 2048;
export const MAX_STABLE_ID_LENGTH = 120;

const ASCII_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const IPV4_OCTET_RE = /^(?:0|[1-9][0-9]{0,2})$/;
const ENDS_IN_NUMBER_RE = /^(?:[0-9]+|0[xX][0-9A-Fa-f]*)$/;
const PORT_RE = /^[0-9]{1,5}$/;
const HEX_GROUP_RE = /^[0-9A-Fa-f]{1,4}$/;
const UNICODE_HOST_CHAR_RE = /^[\p{L}\p{N}\p{M}-]$/u;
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

function normalizeDomainOrIpv4(host: string): string | null {
  if (!host) return null;
  for (const ch of host) {
    const cp = ch.codePointAt(0)!;
    if (FORBIDDEN_HOST_CHARS.has(ch) || isControl(cp) || isWhitespace(cp)) return null;
  }
  // UTS #46 label separators (ideographic / fullwidth / halfwidth full stop) map to '.'.
  const dottedHost = host.replace(/[\u3002\uff0e\uff61]/g, ".");
  const hasTrailingDot = dottedHost.endsWith(".");
  const trimmed = hasTrailingDot ? dottedHost.slice(0, -1) : dottedHost;
  if (!trimmed) return null;
  const labels = trimmed.split(".");
  if (labels.some((label) => label.length === 0)) return null;
  if (ENDS_IN_NUMBER_RE.test(labels[labels.length - 1])) {
    return isValidIpv4Labels(labels) ? host : null;
  }
  for (const label of labels) {
    if (label.startsWith("-") || label.endsWith("-")) return null;
    if (/^[\x00-\x7f]+$/.test(label)) {
      if (!ASCII_LABEL_RE.test(label)) return null;
    } else {
      for (const ch of label) {
        if (!UNICODE_HOST_CHAR_RE.test(ch)) return null;
      }
    }
  }
  try {
    const parsed = new URL(`https://${host}/`);
    if (parsed.protocol !== "https:" || !parsed.hostname) return null;
    const asciiHost = parsed.hostname.endsWith(".") ? parsed.hostname.slice(0, -1) : parsed.hostname;
    if (asciiHost.length < 1 || asciiHost.length > 253) return null;
    const asciiLabels = asciiHost.split(".");
    if (!asciiLabels.every((label) => ASCII_LABEL_RE.test(label))) return null;
    if (ENDS_IN_NUMBER_RE.test(asciiLabels[asciiLabels.length - 1])) return null;
    return hasTrailingDot ? `${asciiHost}.` : asciiHost;
  } catch {
    return null;
  }
}

/**
 * Returns `value` if it is a strict lowercase `https://` URL within `maxLen` Unicode scalars
 * (both raw and after ASCII punycode hostname normalization), with a valid ASCII or Unicode domain,
 * IPv4, or bracketed IPv6 host, optional port `0..65535`, no userinfo, and no whitespace or
 * control characters; otherwise `null`. Never silently trims.
 */
export function validHttpsUrl(value: unknown, maxLen: number = MAX_HTTPS_URL_LENGTH): string | null {
  return validWebUrl(value, "https", maxLen);
}

function validWebUrl(value: unknown, scheme: string, maxLen: number): string | null {
  if (typeof value !== "string" || value.length === 0 || scalarLength(value) > maxLen) return null;
  const prefix = `${scheme}://`;
  if (!value.startsWith(prefix) || value.startsWith(`${prefix}/`)) return null;
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (isControl(cp) || isWhitespace(cp)) return null;
  }
  const rest = value.slice(prefix.length);
  let end = rest.length;
  for (const sep of ["/", "?", "#"]) {
    const idx = rest.indexOf(sep);
    if (idx !== -1 && idx < end) end = idx;
  }
  const authority = rest.slice(0, end);
  const suffix = rest.slice(end);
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
  let portPart = "";
  if (colon !== -1) {
    if (authority.indexOf(":", colon + 1) !== -1) return null;
    host = authority.slice(0, colon);
    const port = authority.slice(colon + 1);
    if (!isValidPort(port)) return null;
    portPart = `:${port}`;
  }
  const normalizedHost = normalizeDomainOrIpv4(host);
  if (normalizedHost === null) return null;
  if (scalarLength(`${prefix}${normalizedHost}${portPart}${suffix}`) > maxLen) return null;
  return value;
}

const URI_SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/u;
const IMAGE_DATA = /^data:image\/[A-Za-z0-9][A-Za-z0-9.+-]*(?:;[^,]*)?,.+/iu;
const RASTER_LINK_DATA = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp)(?:;[^,]*)?,.+/iu;

function referenceScheme(value: string): string | null {
  const match = URI_SCHEME.exec(value);
  if (!match || match[0].length === value.length) return null;
  const scheme = match[1].toLowerCase();
  if (scheme !== "data" && scalarLength(value) > MAX_HTTPS_URL_LENGTH) return null;
  for (const char of value) {
    const cp = char.codePointAt(0)!;
    if (isControl(cp) || isWhitespace(cp)) return null;
  }
  return scheme;
}

export function validImageReference(value: string): boolean {
  const scheme = referenceScheme(value);
  if (scheme === "http" || scheme === "https") {
    return validWebUrl(scheme + value.slice(scheme.length), scheme, MAX_HTTPS_URL_LENGTH) !== null;
  }
  return scheme === "data" && IMAGE_DATA.test(value);
}

export function validLinkReference(value: string): boolean {
  const scheme = referenceScheme(value);
  if (scheme === null || scheme === "javascript" || scheme === "vbscript") return false;
  if (scheme === "http" || scheme === "https") {
    return validWebUrl(scheme + value.slice(scheme.length), scheme, MAX_HTTPS_URL_LENGTH) !== null;
  }
  return scheme !== "data" || RASTER_LINK_DATA.test(value);
}

/**
 * Returns `value` if it is a visible string within `maxLen` Unicode scalars without disallowed
 * control characters (all `Cc` except `\t`, `\n`, `\r`) and with at least one visible character
 * outside ASCII/Unicode `Z*` whitespace, `Cf` format characters (e.g. `U+200B`, `U+FEFF`), and
 * `Cc` controls; otherwise `null`. Preserves original text verbatim.
 */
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

/**
 * Returns `value` if it is a valid stable ID within `maxLen` Unicode scalars without any control
 * characters (`Cc`) or leading/trailing whitespace or `Cf` format characters (including `U+200B`,
 * `U+FEFF`, and `Z*`); otherwise `null`.
 */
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

/** Canonical Unicode NFC key for deduplicating stable IDs across runtimes. */
export function nfcKey(value: string): string {
  return value.normalize("NFC");
}

/** Returns `true` if any two IDs collide under Unicode NFC canonical equivalence. */
export function hasDuplicateNfcIds(ids: Iterable<string>): boolean {
  const seen = new Set<string>();
  for (const item of ids) {
    const key = nfcKey(item);
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}
