// Shared validation helpers for Host-supplied URLs, display text and stable IDs.
// Ported from generation/src/littlepress_generation/answer/host_values.py.
//
// Python re-exports the foundation validators (`littlepress_foundation.contracts.host_values`);
// here they come from `@littlepress/ui-foundation-contracts`, whose `hostValues` module passes the
// same cross-platform conformance cases (ui-foundation/surface/contracts/fixtures/renderer/host-values.json).
// One difference is filled in here: Python's `https_url` returns the URL with its host
// normalized (lowercase ASCII or punycode), while `validHttpsUrl` returns the input unchanged.

import {
  MAX_HTTPS_URL_LENGTH,
  MAX_STABLE_ID_LENGTH,
  hasDuplicateNfcIds,
  nfcKey,
  validDisplayText,
  validHttpsUrl,
  validImageReference,
  validLinkReference,
  validStableId,
} from '@littlepress/ui-foundation-contracts';

export { MAX_HTTPS_URL_LENGTH, MAX_STABLE_ID_LENGTH, hasDuplicateNfcIds, nfcKey };

const ENDS_IN_NUMBER = /^(?:[0-9]+|0[xX][0-9A-Fa-f]*)$/;
const WEB_SCHEME = /^(https?):\/\//i;

function scalarLength(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

function normalizeWebUrl(url: string, maxLen?: number): string | null {
  const match = WEB_SCHEME.exec(url);
  if (!match) return url;
  const scheme = match[1].toLowerCase();
  const rest = url.slice(match[0].length);
  const end = Math.min(...['/', '?', '#'].map((sep) => rest.indexOf(sep)).filter((index) => index !== -1), rest.length);
  const authority = rest.slice(0, end);
  if (authority.startsWith('[')) {
    const result = `${scheme}://${rest}`;
    return maxLen !== undefined && scalarLength(result) > maxLen ? null : result;
  }
  const colon = authority.indexOf(':');
  const host = colon === -1 ? authority : authority.slice(0, colon);
  const port = colon === -1 ? '' : authority.slice(colon);
  const trailingDot = host.endsWith('.');
  const labels = (trailingDot ? host.slice(0, -1) : host).split('.');
  if (ENDS_IN_NUMBER.test(labels[labels.length - 1])) {
    const result = `${scheme}://${rest}`;
    return maxLen !== undefined && scalarLength(result) > maxLen ? null : result;
  }
  // The WHATWG host parser applies UTS #46 non-transitional processing, as Python's `idna` does.
  // eslint-disable-next-line no-control-regex
  let normalized = /^[\x00-\x7f]*$/.test(host) ? host.toLowerCase() : new URL(`https://${host}/`).hostname;
  if (trailingDot && !normalized.endsWith('.')) normalized += '.';
  const result = `${scheme}://${normalized}${port}${rest.slice(end)}`;
  return maxLen !== undefined && scalarLength(result) > maxLen ? null : result;
}

/**
 * `https_url`: a valid compiler-input `https://` URL with its domain host as lowercase ASCII
 * (punycode for a Unicode name), port, path, query and fragment kept verbatim; otherwise `null`.
 */
export function httpsUrl(value: unknown, maxLen: number = MAX_HTTPS_URL_LENGTH): string | null {
  if (validHttpsUrl(value, maxLen) === null) return null;
  return normalizeWebUrl(value as string, maxLen);
}

/** `image_reference`: a displayable HTTP, HTTPS, or image data URL for the Host's loader, else `null`. */
export function imageReference(value: unknown, maxLen?: number): string | null {
  if (typeof value !== 'string' || !validImageReference(value)) return null;
  if (WEB_SCHEME.test(value)) return normalizeWebUrl(value, maxLen);
  return value;
}

/** `link_reference`: an absolute link target for Host dispatch, excluding executable documents, else `null`. */
export function linkReference(value: unknown, maxLen: number = MAX_HTTPS_URL_LENGTH): string | null {
  if (typeof value !== 'string' || !validLinkReference(value)) return null;
  if (WEB_SCHEME.test(value)) return normalizeWebUrl(value, maxLen);
  return value;
}

/** `display_text`: `value` when it is visible text within `maxLen` Unicode scalars, else `null`. */
export function displayText(value: unknown, maxLen: number): string | null {
  return validDisplayText(value, maxLen);
}

/** `stable_id`: `value` when it is a valid stable ID within `maxLen` Unicode scalars, else `null`. */
export function stableId(value: unknown, maxLen: number = MAX_STABLE_ID_LENGTH): string | null {
  return validStableId(value, maxLen);
}
