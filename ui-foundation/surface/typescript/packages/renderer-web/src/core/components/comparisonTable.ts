/**
 * Cell reading for the comparison table, kept free of JSX so it can be tested.
 *
 * The catalog allows a cell `value` (and `previous`) to be text, a number or a
 * boolean. A JSON number is printed the way a chart prints its values
 * (`formatChartNumber`: "12,400", "−620", no rounding); text is drawn exactly as
 * written, with no unit conversion. Compose and SwiftUI print through the same
 * rule (`displayNumber`).
 */

import { formatChartNumber } from "./seriesCharts.ts";

/**
 * The text a cell field, or a metric strip value, is drawn as, or null when there
 * is nothing to draw. Numbers are grouped with commas and take a true minus sign;
 * strings and booleans are printed as sent.
 */
export function cellText(value: unknown): string | null {
  if (typeof value === "string") return value.length > 0 ? value : null;
  if (typeof value === "number") return Number.isFinite(value) ? formatChartNumber(value) : null;
  if (typeof value === "boolean") return String(value);
  return null;
}

/** The status tones a cell may carry: the chip tone set (`ui-chip`, `LPChip_Default`). */
export const CELL_TONES = ["default", "accent", "info", "positive", "warning", "danger"] as const;
export type CellTone = (typeof CELL_TONES)[number];

/**
 * A cell's status tone, or null when it has none. The server refuses any other
 * value; a hand-written or older surface that still carries one is drawn plain
 * rather than guessed at. The tone only colours the cell: its text has to say
 * the state ("Submitted", "Missing"), so nothing is lost without colour.
 */
export function cellTone(cell: unknown): CellTone | null {
  if (cell === null || typeof cell !== "object" || Array.isArray(cell)) return null;
  const tone = (cell as Record<string, unknown>).tone;
  return typeof tone === "string" && (CELL_TONES as readonly string[]).includes(tone) ? (tone as CellTone) : null;
}

/**
 * A column's unit ("SGD", "%", "days"), or null when it has none. It is display
 * only: it never changes the values, and whether the column lines up at the end
 * still depends only on its values being JSON numbers.
 */
export function columnUnit(column: unknown): string | null {
  if (column === null || typeof column !== "object" || Array.isArray(column)) return null;
  const unit = (column as Record<string, unknown>).unit;
  return typeof unit === "string" && unit.trim().length > 0 ? unit : null;
}

/** A cell's `value`: a record's field, or the cell itself when it is a bare scalar. */
export function cellValue(cell: unknown): unknown {
  if (cell !== null && typeof cell === "object" && !Array.isArray(cell)) {
    return (cell as Record<string, unknown>).value;
  }
  return cell;
}

/** Where a value column's text sits in its box: at the line's end for numbers, centred otherwise. */
export type ColumnAlignment = "end" | "center";

/**
 * How one value column lines up. The header and every cell of the column use the
 * same answer, so a header always sits over its values: a numeric column puts
 * both at the end of the line (the right in a left-to-right page, the left in a
 * right-to-left one), a text column centres both. The pinned row-label column is
 * not a value column; it stays at the start.
 */
export function columnAlignment(numeric: readonly boolean[], index: number): ColumnAlignment {
  return numeric[index] === true ? "end" : "center";
}

/**
 * Which columns hold numbers. A column is numeric when it has at least one value
 * and every value present in it is a JSON number; a missing cell does not count
 * against it, a numeric-looking string ("12,000", "3.1%") does. Numeric columns
 * are right-aligned with tabular figures, header included, so digits line up.
 */
export function numericColumns(rows: readonly unknown[], columnCount: number): boolean[] {
  return Array.from({ length: columnCount }, (_unused, index) => {
    let seen = false;
    for (const row of rows) {
      const cells = row !== null && typeof row === "object" ? (row as Record<string, unknown>).cells : undefined;
      if (!Array.isArray(cells) || index >= cells.length) continue;
      const value = cellValue(cells[index]);
      if (value === null || value === undefined) continue;
      if (typeof value !== "number" || !Number.isFinite(value)) return false;
      seen = true;
    }
    return seen;
  });
}
