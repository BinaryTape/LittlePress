import type { Page } from "@playwright/test";

/*
 * Saved runs as the page keeps them in localStorage (src/playground/flow/history/localHistory.ts):
 * one key per page, a JSON array of record texts, newest first. Tests write runs here as if they
 * had been generated earlier, and read back what the page saved.
 */

export type Product = "widget" | "report";

export type SavedRun = {
  run_id: string;
  product: Product;
  title: string;
  created_at: string;
  completed_at: string;
  model: string | null;
  engine: "live" | "offline";
  usage: Record<string, unknown> | null;
  /** The request exactly as the page sent it, so large integers keep their digits. */
  requestText: string;
  artifact: Record<string, unknown>;
  material_source?: "model_knowledge" | "sample_data" | null;
};

export const historyKey = (product: Product) => `littlepress.playground.history.v1.${product}`;

/** The record text the page writes: the request member last, as it was sent. */
function recordText(run: SavedRun): string {
  const { requestText, ...rest } = run;
  return `${JSON.stringify({ material_source: null, ...rest }).slice(0, -1)},"request":${requestText}}`;
}

/** Replaces one page's history with `runs`; the page must be open on the app's origin. */
export async function writeRuns(page: Page, product: Product, runs: SavedRun[]) {
  const texts = [...runs].sort((a, b) => b.created_at.localeCompare(a.created_at)).map(recordText);
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [historyKey(product), JSON.stringify(texts)] as const);
}

/** What the page saved for one page, newest first, parsed. */
export async function readRuns(page: Page, product: Product): Promise<Array<Record<string, any>>> {
  const raw = await page.evaluate((key) => localStorage.getItem(key), historyKey(product));
  return raw ? (JSON.parse(raw) as string[]).map((text) => JSON.parse(text)) : [];
}
