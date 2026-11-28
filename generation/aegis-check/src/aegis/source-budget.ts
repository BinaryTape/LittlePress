/** Raw-source admission policy, not a JavaScript lexer or a bound on all parser recursion. */
const DELIMITER_LAYERS = 128;

/** One linear admission scan; fixed delimiter stack. Literals/comments deliberately count too. */
export function scanSourceAdmission(source: string, lines: number[]): { surrogate?: number; nesting?: number } {
  const stack = new Uint8Array(DELIMITER_LAYERS);
  let depth = 0;
  let nesting: number | undefined;
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = source.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { i++; continue; }
      return { surrogate: i, nesting };
    }
    if (c >= 0xdc00 && c <= 0xdfff) return { surrogate: i, nesting };
    if (c === 13) { if (source.charCodeAt(i + 1) === 10) i++; lines.push(i + 1); }
    else if (c === 10 || c === 0x2028 || c === 0x2029) lines.push(i + 1);
    // Keep scanning after nesting failure: later invalid Unicode and byte budget have precedence.
    if (nesting !== undefined) continue;
    if (c === 40 || c === 91 || c === 123) {
      if (depth === DELIMITER_LAYERS) nesting = i;
      else stack[depth++] = c;
    } else if (depth && ((c === 41 && stack[depth - 1] === 40)
      || (c === 93 && stack[depth - 1] === 91) || (c === 125 && stack[depth - 1] === 123))) {
      depth--;
    }
  }
  return { nesting };
}
