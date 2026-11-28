import { useCallback, useState, useSyncExternalStore } from "react";

/*
 * Code blocks written in several languages share a choice: pick Python in one and every block of
 * the same group (`tab-group` in the page source, e.g. "language") on every page shows Python,
 * now and on the next visit. The choice is kept in this browser only.
 */

const KEY = "lp-docs-tab-groups-v1";
const listeners = new Set<() => void>();
let chosen: Record<string, string> = read();

function read(): Record<string, string> {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function choose(group: string, value: string) {
  chosen = { ...chosen, [group]: value };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(chosen));
  } catch {
    // The choice still holds for this visit.
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * The tab shown in a block of tabs: the group's choice when this block has that tab, otherwise
 * the block's first. A block without a group keeps its own choice.
 */
export function useCodeTab(values: string[], defaultValue: string, group?: string): [string, (value: string) => void] {
  const shared = useSyncExternalStore(subscribe, () => (group ? chosen[group] : undefined), () => undefined);
  const [own, setOwn] = useState(defaultValue);
  const value = group ? (shared && values.includes(shared) ? shared : defaultValue) : own;
  const set = useCallback((next: string) => (group ? choose(group, next) : setOwn(next)), [group]);
  return [value, set];
}
