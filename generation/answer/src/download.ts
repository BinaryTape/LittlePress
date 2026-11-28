// What an LP-MDX `<download>` may save, and the name it saves under.
// Ported from generation/src/littlepress_generation/answer/download.py.
//
// The renderers write the file on the device (`LPDownload_Default`); the compiler only checks, with
// the Host's `data`, that the value can become one: a list of objects, whose header order `columns`
// gives, or a 2-D list whose first row is the header, every cell a string, number, boolean or null.
// The filename is cleaned the same way the renderers clean it again
// (`ui-foundation/surface/contracts/fixtures/renderer/download-export.json`).

/** The name a file is saved under when nothing of the written one is left. */
export const DEFAULT_FILENAME = 'download';
/** The most code points of a filename before its extension. */
export const MAX_FILENAME_BASE = 80;
const SAFE_ASCII = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 ._-()');
const TRIM = ' .';

export type Shape = 'objects' | 'rows';

function denied(point: number): boolean {
  return point === 0x2028 || point === 0x2029 || point === 0xfeff || (point >= 0x200b && point < 0x2010)
    || (point >= 0x202a && point < 0x202f) || (point >= 0x2066 && point < 0x206a);
}

function kept(character: string): boolean {
  if (SAFE_ASCII.has(character)) return true;
  const point = character.codePointAt(0)!;
  return point >= 0xa0 && !denied(point) && !(point >= 0xd800 && point <= 0xdfff);
}

function strip(text: string, chars: string, start: boolean, end: boolean): string {
  let low = 0;
  let high = text.length;
  while (start && low < high && chars.includes(text[low])) low += 1;
  while (end && high > low && chars.includes(text[high - 1])) high -= 1;
  return text.slice(low, high);
}

/**
 * `name` as a file may be saved under: only letters, digits, spaces, `. _ - ( )` and printable non-ASCII
 * characters, no leading dot, at most 80 code points, with the extension of `format` (`.csv` or `.json`)
 * in place of a written `.csv` or `.json`.
 */
export function safeFilename(name: string, format: string): string {
  const extension = format === 'json' ? '.json' : '.csv';
  let base = [...name].filter(kept).join('');
  for (const known of ['.csv', '.json']) {
    // ASCII case only, as every renderer compares it.
    if (base.slice(-known.length).replace(/[A-Z]/g, (c) => c.toLowerCase()) === known) {
      base = base.slice(0, -known.length);
      break;
    }
  }
  base = strip([...strip(base, TRIM, true, true)].slice(0, MAX_FILENAME_BASE).join(''), TRIM, false, true);
  return (base || DEFAULT_FILENAME) + extension;
}

function scalar(value: unknown): boolean {
  return value === null || ['string', 'boolean', 'number'].includes(typeof value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `objects` for a list of flat objects, `rows` for a list of flat lists (an empty list is `rows`),
 * `null` for anything a file cannot hold: not a list, rows of mixed kinds, or an object or list as a cell.
 */
export function tableShape(value: unknown): Shape | null {
  if (!Array.isArray(value)) return null;
  if (value.every((row) => Array.isArray(row) && row.every(scalar))) return 'rows';
  if (value.every((row) => isObject(row) && Object.values(row).every(scalar))) return 'objects';
  return null;
}

/**
 * Where two names are the same text in different Unicode forms (equal once NFC-normalised, different code
 * points): `columns` (two of them), `keys` (two keys of one row) or `column` (a row key and the column that
 * names it). `null` when there is no such pair. A file must be the same on every platform, so the
 * download is refused instead.
 */
export function unicodeClash(rows: Iterable<Record<string, unknown>>, columns: readonly string[]): string | null {
  const named = new Map<string, string>();
  for (const column of columns) {
    const form = column.normalize('NFC');
    if (!named.has(form)) named.set(form, column);
    if (named.get(form) !== column) return 'columns';
  }
  for (const row of rows) {
    const seen = new Set<string>();
    for (const key of Object.keys(row)) {
      const form = key.normalize('NFC');
      if (seen.has(form)) return 'keys';
      if ((named.get(form) ?? key) !== key) return 'column';
      seen.add(form);
    }
  }
  return null;
}

/**
 * Whether a column, a key or a text cell starts with U+FEFF. Swift's JSON decoding drops that character
 * at the start of a string and Web and Kotlin keep it, so the file would differ.
 */
export function leadingBom(rows: readonly unknown[], columns: readonly string[]): boolean {
  const texts: unknown[] = [...columns];
  for (const row of rows) {
    if (isObject(row)) texts.push(...Object.keys(row), ...Object.values(row));
    else if (Array.isArray(row)) texts.push(...row);
  }
  return texts.some((text) => typeof text === 'string' && text.startsWith('\ufeff'));
}

/** Whether `path` is one of the Host's `exports` or lies below one. */
export function exported(path: string, exports: readonly string[]): boolean {
  return exports.some((allowed) => path === allowed || path.startsWith(`${allowed}/`));
}
