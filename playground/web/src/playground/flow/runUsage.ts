import { useEffect, useState } from "react";
import { apiBaseUrl } from "../playgroundApi.ts";
import { readHistoryUsage, type HistoryUsage } from "./history/historyUsage.ts";

/**
 * A finished run's usage does not change, so one read serves both the Usage panel and the run
 * facts above the result. A read that fails is forgotten, so Retry asks the service again.
 */
const reads = new Map<string, Promise<HistoryUsage>>();

/** How long to wait before asking once more when the run was not finished yet (409). */
export const usageNotReadyRetryMs = 1500;

/**
 * `terminalSeen`: the page received the run's terminal event. A run whose end the page did not
 * see may really still be running, so a 409 there is shown at once and the reader can retry.
 */
export function loadRunUsage(
  product: "widget" | "report",
  runId: string,
  {
    terminalSeen = false,
    fetcher = (input, init) => fetch(input, init),
    wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: { terminalSeen?: boolean; fetcher?: typeof fetch; wait?: (ms: number) => Promise<void> } = {},
): Promise<HistoryUsage> {
  const key = `${product}/${runId}`;
  const cached = reads.get(key);
  if (cached) return cached;
  const ask = () => fetcher(`${apiBaseUrl}/api/service/${product}-generations/${encodeURIComponent(runId)}/usage`);
  // The relay answers 409 `usage_not_ready` while the service still lists the run as accepted or
  // running. Read after the run's terminal event, that means the read came early, so ask once
  // more a little later; any other failure is final.
  const read = ask().then(async (response) => {
    if (response.status === 409 && terminalSeen) {
      await wait(usageNotReadyRetryMs);
      response = await ask();
    }
    if (!response.ok) throw new Error("Usage unavailable");
    const usage = readHistoryUsage(await response.json());
    if (!usage) throw new Error("Invalid usage");
    return usage;
  });
  reads.set(key, read);
  read.catch(() => { if (reads.get(key) === read) reads.delete(key); });
  return read;
}

/**
 * The final usage of the finished run on screen (the page received its terminal event), which
 * names the model the service says it used:
 * `saved` when the usage came with a history record, otherwise read once from the service.
 * Undefined while there is no finished run or the read is under way, null when the read failed.
 * An answer that arrives after another run is on screen is dropped, so it never names that run's model.
 */
export function useRunUsage(product: "widget" | "report", runId: string | null, saved?: HistoryUsage): HistoryUsage | null | undefined {
  const [result, setResult] = useState<{ key: string; usage: HistoryUsage | null } | null>(null);
  const key = `${product}/${runId ?? ""}`;
  useEffect(() => {
    if (!runId || saved) return;
    let current = true;
    loadRunUsage(product, runId, { terminalSeen: true }).then(
      (usage) => { if (current) setResult({ key, usage }); },
      () => { if (current) setResult({ key, usage: null }); },
    );
    return () => { current = false; };
  }, [product, runId, key, saved]);
  if (!runId) return undefined;
  return saved ?? (result?.key === key ? result.usage : undefined);
}
