/**
 * The LPTable_Default layout rule, shared word for word with Compose and SwiftUI
 * (`contracts/fixtures/renderer/table-layout.json`). Inputs are measured single-line widths
 * that already include a cell's horizontal padding, so the rule is a pure function. Row
 * heights are left to the browser's table layout; the native renderers apply the fixture's
 * `rowCases` themselves.
 */

export const minColumnWidth = 48;
export const maxColumnWidth = 280;

export type MeasuredCell = { width: number; colSpan?: number; rowSpan?: number };
export type TableLayout = { columnWidths: number[]; scroll: boolean; wrapped: Array<[number, number]> };
/** Where a cell is drawn: its first row and column and how many of each it covers. */
export type PlacedCell = { row: number; column: number; rowSpan: number; colSpan: number };

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

/**
 * Places each cell as HTML does, within the table: row by row, in the next column no
 * row-spanning cell above has taken. A `colSpan` stops before a taken column and at the last
 * column, a `rowSpan` at the last row of its group (`groupStarts`: the first body row, each
 * section row, the first footer row), and a cell with no column left is not drawn (`null`).
 */
export function placeTableCells(
  columns: number,
  rows: readonly (readonly { colSpan?: unknown; rowSpan?: unknown }[])[],
  groupStarts: readonly number[] = [],
): Array<Array<PlacedCell | null>> {
  const starts = [...new Set(groupStarts)].filter((start) => start > 0 && start < rows.length).sort((a, b) => a - b);
  const taken = new Set<string>();
  return rows.map((row, rowIndex) => {
    const end = starts.find((start) => start > rowIndex) ?? rows.length;
    let column = 0;
    return row.map((cell) => {
      while (column < columns && taken.has(`${rowIndex}:${column}`)) column += 1;
      if (column >= columns) return null;
      let colSpan = Math.min(count(cell.colSpan), columns - column);
      for (let step = 1; step < colSpan; step += 1) {
        if (taken.has(`${rowIndex}:${column + step}`)) { colSpan = step; break; }
      }
      const rowSpan = Math.min(count(cell.rowSpan), end - rowIndex);
      for (let down = 0; down < rowSpan; down += 1) {
        for (let across = 0; across < colSpan; across += 1) taken.add(`${rowIndex + down}:${column + across}`);
      }
      const placed = { row: rowIndex, column, rowSpan, colSpan };
      column += colSpan;
      return placed;
    });
  });
}

/**
 * The rows where a span's group starts, counted over the header rows followed by the body
 * rows: the first body row, each section row and the first footer row.
 */
export function tableGroupStarts(headerRows: number, sectionRows: readonly number[], bodyRows: number, footerRows: number): number[] {
  const starts = headerRows > 0 ? [headerRows] : [];
  for (const row of sectionRows) starts.push(headerRows + row);
  if (footerRows > 0) starts.push(headerRows + bodyRows - footerRows);
  return starts;
}

export function layoutTableColumns(
  container: number,
  columns: number,
  rows: readonly (readonly MeasuredCell[])[],
  groupStarts: readonly number[] = [],
): TableLayout {
  const placed = placeTableCells(columns, rows, groupStarts).flatMap((row, rowIndex) =>
    row.flatMap((cell, cellIndex) => (cell ? [{ ...cell, width: rows[rowIndex][cellIndex].width }] : [])));
  const widths = Array.from({ length: columns }, (_, column) => {
    const own = placed.filter(cell => cell.colSpan === 1 && cell.column === column).map(cell => cell.width);
    return Math.min(Math.max(own.length ? Math.max(...own) : minColumnWidth, minColumnWidth), maxColumnWidth);
  });
  // Spanning cells in placement order: header rows first, then body rows, each left to right.
  for (const cell of placed) {
    if (cell.colSpan === 1) continue;
    const need = Math.min(cell.width, maxColumnWidth * cell.colSpan);
    const end = cell.column + cell.colSpan;
    const have = widths.slice(cell.column, end).reduce((sum, width) => sum + width, 0);
    if (need > have) {
      const extra = (need - have) / cell.colSpan;
      for (let column = cell.column; column < end; column += 1) widths[column] += extra;
    }
  }
  const total = widths.reduce((sum, width) => sum + width, 0);
  const scroll = total > container;
  const final = total > 0 && total < container ? widths.map(width => width * container / total) : widths;
  const wrapped: Array<[number, number]> = [];
  for (const cell of placed) {
    const given = final.slice(cell.column, cell.column + cell.colSpan).reduce((sum, width) => sum + width, 0);
    if (cell.width > given + 1e-9) wrapped.push([cell.row, cell.column]);
  }
  return { columnWidths: final, scroll, wrapped };
}
