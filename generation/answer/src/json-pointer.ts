// Small RFC 6901 reader shared by A2UI validation and layout planning.
// Ported from generation/src/littlepress_generation/json_pointer.py.

/** Returned by `resolvePointer` when the pointer dangles. */
export const MISSING: unique symbol = Symbol('MISSING');

/** Resolve an absolute JSON Pointer, returning `MISSING` when it dangles. */
export function resolvePointer(document: unknown, pointer: string): unknown {
  if (pointer === '') return document;
  if (!pointer.startsWith('/')) return MISSING;
  let current: unknown = document;
  // Like the Python reader, every leading slash is dropped before splitting.
  for (const rawToken of pointer.replace(/^\/+/, '').split('/')) {
    const token = rawToken.replaceAll('~1', '/').replaceAll('~0', '~');
    if (Array.isArray(current)) {
      if (!/^-*[0-9]+$/.test(token) || !/^-?[0-9]+$/.test(token)) return MISSING;
      const index = Number(token);
      if (index < 0 || index >= current.length) return MISSING;
      current = current[index];
    } else if (typeof current === 'object' && current !== null) {
      if (!Object.hasOwn(current, token)) return MISSING;
      current = (current as Record<string, unknown>)[token];
    } else {
      return MISSING;
    }
  }
  return current;
}

/** Whether an absolute JSON Pointer resolves inside `document`. */
export function pointerExists(document: unknown, pointer: string): boolean {
  return resolvePointer(document, pointer) !== MISSING;
}
