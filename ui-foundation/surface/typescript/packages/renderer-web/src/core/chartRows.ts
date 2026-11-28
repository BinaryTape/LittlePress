import type { A2uiJsonObject } from "./messages.ts";

/**
 * One readable fallback line for an `lp.chart-elements` row. The row has to say what it holds
 * when a chart is unavailable. A record with several numeric fields names each series field;
 * the single `{label, value}` shape the catalog documents keeps reading as `label: value`.
 */
export function chartRowText(record: A2uiJsonObject): string {
  const label = rowLabel(record);
  const value = rowValueText(record);
  if (label === null) return value ?? "";
  return value === null ? label : `${label}: ${value}`;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** The row label: the documented fields first, then the first text the row carries. */
function rowLabel(record: A2uiJsonObject): string | null {
  for (const key of ["label", "name"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  for (const value of Object.values(record)) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

function rowValueText(record: A2uiJsonObject): string | null {
  const numeric = Object.entries(record).filter(([, value]) => isFiniteNumber(value));
  if (numeric.length === 1 && numeric[0][0] === "value") return String(numeric[0][1]);
  if (numeric.length > 0) return numeric.map(([name, value]) => `${name}=${String(value)}`).join(", ");
  // A row whose value is text (a formatted amount, a timeline detail) keeps showing that text.
  const value = record.value;
  return typeof value === "string" && value.length > 0 ? value : null;
}
