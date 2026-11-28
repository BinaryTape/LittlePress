/*
 * What `LPDownload_Default` saves: the value at its `/data/` path written as a CSV or JSON file
 * on the device. Compose and SwiftUI write the same bytes for every case of
 * `contracts/fixtures/renderer/download-export.json`; nothing here depends on how an object's
 * keys happen to be ordered.
 */

export type DownloadFormat = "csv" | "json";
export type DownloadError = "too_large" | "invalid_data";
export type DownloadFile =
  | { ok: true; bytes: Uint8Array; mime: string }
  | { ok: false; error: DownloadError };

/** The most bytes a file may have; one more and nothing is saved. */
export const MAX_DOWNLOAD_BYTES = 1024 * 1024;
export const DEFAULT_DOWNLOAD_NAME = "download";
const MAX_NAME_BASE = 80;
const BOM = "﻿";

export function downloadMime(format: DownloadFormat): string {
  return format === "csv" ? "text/csv;charset=utf-8" : "application/json";
}

type Cell = string | number | boolean | null;
type Shape = "objects" | "rows";

function isCell(value: unknown): value is Cell {
  return value === null || typeof value === "string" || typeof value === "boolean"
    || (typeof value === "number" && Number.isFinite(value));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `rows` for a 2-D list (and an empty list), `objects` for a list of flat objects, else null. */
export function downloadShape(value: unknown): Shape | null {
  if (!Array.isArray(value)) return null;
  if (value.every((row) => Array.isArray(row) && row.every(isCell))) return "rows";
  if (value.every((row) => isObject(row) && Object.values(row).every(isCell))) return "objects";
  return null;
}

/**
 * Whether two names are one text in two Unicode forms (equal in NFC, different code points):
 * two `columns`, two keys of one row, or a key and the column that names it. Swift compares
 * strings by canonical equivalence and Web and Kotlin by code points, so such a file would differ
 * between platforms (a value dropped, another cell filled); it is refused instead.
 */
export function unicodeClash(rows: readonly Record<string, unknown>[], columns: readonly string[]): boolean {
  const named = new Map<string, string>();
  for (const column of columns) {
    const form = column.normalize("NFC");
    if ((named.get(form) ?? column) !== column) return true;
    named.set(form, column);
  }
  for (const row of rows) {
    const seen = new Set<string>();
    for (const key of Object.keys(row)) {
      const form = key.normalize("NFC");
      if (seen.has(form) || (named.get(form) ?? key) !== key) return true;
      seen.add(form);
    }
  }
  return false;
}

/**
 * Whether a column, a key or a text cell starts with U+FEFF. Swift's JSON decoding drops that
 * character at the start of a string, so the file would differ between platforms; it is refused.
 * Inside a string every platform keeps it.
 */
export function leadingBom(rows: readonly unknown[], columns: readonly string[]): boolean {
  const starts = (text: unknown) => typeof text === "string" && text.startsWith("\ufeff");
  if (columns.some(starts)) return true;
  return rows.some((row) => Array.isArray(row)
    ? row.some(starts)
    : isObject(row) && Object.entries(row).some(([key, cell]) => starts(key) || starts(cell)));
}

/** ECMAScript number text: what `String(n)` writes, which the native renderers reproduce. */
export function numberText(value: number): string {
  return String(value);
}

const leadingSpace = /^[ \t\n\r\u000b\u000c]*/;

function csvCell(value: Cell | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return numberText(value);
  let text = value;
  // A spreadsheet runs a cell that starts like a formula; only text can, never a number.
  const first = text.replace(leadingSpace, "").charAt(0);
  if (text.startsWith("\t") || text.startsWith("\r") || first === "=" || first === "+" || first === "-" || first === "@") {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function jsonString(value: string): string {
  let out = '"';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const character = value[index];
    if (character === '"') out += '\\"';
    else if (character === "\\") out += "\\\\";
    else if (character === "\b") out += "\\b";
    else if (character === "\f") out += "\\f";
    else if (character === "\n") out += "\\n";
    else if (character === "\r") out += "\\r";
    else if (character === "\t") out += "\\t";
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else out += character;
  }
  return `${out}"`;
}

function jsonScalar(value: Cell): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return numberText(value);
  return jsonString(value);
}

/** Code-unit order, the same in every language: `<` on strings compares UTF-16 code units. */
function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

class TooLarge extends Error {}

/** Collects UTF-8 bytes and stops as soon as there are more than the limit. */
class Writer {
  private readonly encoder = new TextEncoder();
  private readonly chunks: Uint8Array[] = [];
  private size = 0;

  write(text: string): void {
    const chunk = this.encoder.encode(text);
    this.size += chunk.length;
    if (this.size > MAX_DOWNLOAD_BYTES) throw new TooLarge();
    this.chunks.push(chunk);
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }
}

function writeCsv(writer: Writer, rows: readonly (readonly (Cell | undefined)[])[]): void {
  writer.write(BOM);
  const width = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
  for (const row of rows) {
    const cells = Array.from({ length: width }, (_, index) => csvCell(row[index]));
    writer.write(`${cells.join(",")}\r\n`);
  }
}

function writeJson(writer: Writer, value: unknown[], shape: Shape, columns: readonly string[]): void {
  if (value.length === 0) {
    writer.write("[]\n");
    return;
  }
  writer.write("[\n");
  value.forEach((row, index) => {
    const separator = index < value.length - 1 ? ",\n" : "\n";
    let entries: string[];
    let open: string;
    let close: string;
    if (shape === "objects") {
      const record = row as Record<string, Cell>;
      const keys = Object.keys(record);
      const listed = columns.filter((column) => Object.hasOwn(record, column));
      const rest = keys.filter((key) => !columns.includes(key)).sort(byCodeUnits);
      entries = [...listed, ...rest].map((key) => `${jsonString(key)}: ${jsonScalar(record[key])}`);
      [open, close] = ["{", "}"];
    } else {
      entries = (row as Cell[]).map(jsonScalar);
      [open, close] = ["[", "]"];
    }
    if (entries.length === 0) {
      writer.write(`  ${open}${close}${separator}`);
      return;
    }
    writer.write(`  ${open}\n`);
    entries.forEach((entry, at) => writer.write(`    ${entry}${at < entries.length - 1 ? ",\n" : "\n"}`));
    writer.write(`  ${close}${separator}`);
  });
  writer.write("]\n");
}

/**
 * The file for `value`: a list of flat objects (written in `columns` order, which it then
 * needs) or a 2-D list whose first row is the header. `invalid_data` for anything else and
 * `too_large` past 1 MiB, never a cut-off file.
 */
export function downloadFile(value: unknown, format: DownloadFormat, columns?: readonly string[] | null): DownloadFile {
  const shape = downloadShape(value);
  const named = Array.isArray(columns) ? columns.filter((column): column is string => typeof column === "string") : [];
  if (shape === null || (shape === "objects" && (value as unknown[]).length > 0 && named.length === 0)) {
    return { ok: false, error: "invalid_data" };
  }
  const list = value as unknown[];
  // An empty list with `columns` is written as objects too, so its columns are checked alike.
  if (leadingBom(list, named) || ((shape === "objects" || list.length === 0)
    && unicodeClash(shape === "objects" ? list as Record<string, unknown>[] : [], named))) {
    return { ok: false, error: "invalid_data" };
  }
  // An empty list has no rows to tell its kind: with `columns` it is objects, so the header stays.
  const kind: Shape = list.length === 0 && named.length > 0 ? "objects" : shape;
  const writer = new Writer();
  try {
    if (format === "json") {
      writeJson(writer, list, kind, named);
    } else if (kind === "objects") {
      writeCsv(writer, [named, ...list.map((row) => named.map((column) => (row as Record<string, Cell>)[column]))]);
    } else {
      writeCsv(writer, list as Cell[][]);
    }
  } catch (error) {
    if (error instanceof TooLarge) return { ok: false, error: "too_large" };
    throw error;
  }
  return { ok: true, bytes: writer.bytes(), mime: downloadMime(format) };
}

const safeAscii = /^[A-Za-z0-9 ._\-()]$/;

function keptCodePoint(character: string): boolean {
  if (safeAscii.test(character)) return true;
  const point = character.codePointAt(0)!;
  if (point < 0xa0 || (point >= 0xd800 && point <= 0xdfff)) return false;
  return !(point === 0x2028 || point === 0x2029 || point === 0xfeff || (point >= 0x200b && point <= 0x200f)
    || (point >= 0x202a && point <= 0x202e) || (point >= 0x2066 && point <= 0x2069));
}

function trimNameEdges(name: string, leading: boolean): string {
  let start = 0;
  let end = name.length;
  while (leading && start < end && (name[start] === " " || name[start] === ".")) start += 1;
  while (end > start && (name[end - 1] === " " || name[end - 1] === ".")) end -= 1;
  return name.slice(start, end);
}

/**
 * The name a file is saved under: only letters, digits, spaces, `. _ - ( )` and printable
 * non-ASCII characters, no leading dot, at most 80 code points, and the extension of `format`.
 */
export function safeDownloadFilename(name: unknown, format: DownloadFormat): string {
  const extension = format === "json" ? ".json" : ".csv";
  let base = [...(typeof name === "string" ? name : "")].filter(keptCodePoint).join("");
  for (const known of [".csv", ".json"]) {
    if (base.slice(-known.length).replace(/[A-Z]/g, (letter) => letter.toLowerCase()) === known) {
      base = base.slice(0, -known.length);
      break;
    }
  }
  base = trimNameEdges([...trimNameEdges(base, true)].slice(0, MAX_NAME_BASE).join(""), false);
  return `${base || DEFAULT_DOWNLOAD_NAME}${extension}`;
}
