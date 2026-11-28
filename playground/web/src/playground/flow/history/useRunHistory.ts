import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { loadRunUsage } from "../runUsage";
import type { HistoryRecord } from "./historyResults";
import {
  clearRuns, deleteRun, listRuns, pageStorage, readRun, saveRun, saveRunUsage,
  type HistoryFailure, type HistoryKind, type RunDetail, type RunSummary,
} from "./localHistory";

export type HistoryItem = Omit<RunSummary, "product"> & {
  /** The record was read but cannot be shown on this page; it can still be deleted. */
  broken?: boolean;
};
export type HistoryNotice = "read_failed" | "open_failed" | "not_found" | "invalid" | "delete_failed" | "save_failed" | null;
type ActionNotice = "open_failed" | "not_found" | "invalid" | "delete_failed" | "save_failed" | null;

/**
 * Pages used to keep the last-viewed run ID here to reopen it on the next visit; they now open on
 * their empty start, so the old value is removed.
 */
const retiredSelectionKey = (kind: HistoryKind) => `littlepress.playground.history-selected.v1.${kind}`;

const SEARCH_DELAY_MS = 300;
const SEARCH_LIMIT = 200;

/**
 * This page's saved Widget or Report runs, kept in this browser (localHistory). `save` writes a
 * finished run; this hook also lists, opens and deletes. `decode` rebuilds a page value from a
 * run's original request and result, `encode` turns a finished value into that record. Results
 * opened or generated here are kept in memory for this page, so reopening them reads nothing.
 */
export function useRunHistory<T>(kind: HistoryKind, decode: (detail: RunDetail) => T, encode: (value: T) => HistoryRecord | null) {
  const decoder = useRef(decode);
  decoder.current = decode;
  const encoder = useRef(encode);
  encoder.current = encode;
  const [list, setList] = useState<{ items: HistoryItem[]; next: string | null; ready: boolean; available: boolean; failed: boolean }>(
    { items: [], next: null, ready: false, available: true, failed: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const [query, setQueryState] = useState("");
  const queryRef = useRef(query);
  const [actionNotice, setActionNotice] = useState<ActionNotice>(null);
  const memory = useRef(new Map<string, T>());
  const [memoryVersion, setMemoryVersion] = useState(0);
  const openSequence = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; openSequence.current += 1; };
  }, []);
  useEffect(() => {
    try { window.localStorage.removeItem(retiredSelectionKey(kind)); } catch { /* Storage may be disabled. */ }
  }, [kind]);

  const remember = useCallback((id: string, value: T) => {
    // Newest last, so the most recent result for a preset is found first.
    memory.current.delete(id);
    memory.current.set(id, value);
    setMemoryVersion((version) => version + 1);
  }, []);

  /** Shared handling for an answer that is not about this record alone. */
  const refused = useCallback((failure: HistoryFailure): boolean => {
    if (failure !== "unavailable") return false;
    setList({ items: [], next: null, ready: true, available: false, failed: false });
    return true;
  }, []);

  const reload = useCallback((search = queryRef.current) => {
    const result = listRuns(pageStorage(), { product: kind, q: search.slice(0, SEARCH_LIMIT) });
    if (!mounted.current) return;
    setLoadingMore(false);
    if (!result.ok) {
      if (!refused(result.failure)) setList((previous) => ({ ...previous, ready: true, failed: true }));
      return;
    }
    setList((previous) => {
      const broken = new Set(previous.items.filter((item) => item.broken).map((item) => item.id));
      const items = result.value.items.map(({ product: _product, ...item }) => broken.has(item.id) ? { ...item, broken: true } : item);
      return { items, next: result.value.next, ready: true, available: true, failed: false };
    });
  }, [kind, refused]);

  // The first list loads at once; a changed search waits until typing pauses.
  const firstLoad = useRef(true);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      firstLoad.current = false;
      reload(query);
    }, firstLoad.current ? 0 : SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query, reload]);

  const setQuery = useCallback((value: string) => {
    queryRef.current = value;
    setQueryState(value);
  }, []);

  const loadMore = useCallback(async () => {
    if (!list.next || loadingMore) return;
    const result = listRuns(pageStorage(), { product: kind, q: queryRef.current.slice(0, SEARCH_LIMIT), before: list.next });
    if (!result.ok) {
      if (!refused(result.failure)) setList((previous) => ({ ...previous, failed: true }));
      return;
    }
    setList((previous) => {
      const known = new Set(previous.items.map((item) => item.id));
      const added = result.value.items.filter((item) => !known.has(item.id)).map(({ product: _product, ...item }) => item);
      return { ...previous, items: [...previous.items, ...added], next: result.value.next, failed: false };
    });
  }, [kind, list.next, loadingMore, refused]);

  const forget = useCallback((id?: string) => {
    if (id) memory.current.delete(id);
    else memory.current.clear();
    setMemoryVersion((version) => version + 1);
    setList((previous) => id
      ? { ...previous, items: previous.items.filter((item) => item.id !== id) }
      : { ...previous, items: [], next: null });
  }, []);

  /**
   * A run finished on this page: keep its value, write its record, and refresh the list. Its usage
   * is added to the record once the service reports it.
   */
  const save = useCallback(async (id: string, value: T) => {
    remember(id, value);
    const record = encoder.current(value);
    if (!record) return;
    const storage = pageStorage();
    const result = saveRun(storage, record.run, record.requestText);
    if (!result.ok && result.failure !== "unavailable") setActionNotice("save_failed");
    reload();
    if (result.ok && !record.run.usage) {
      loadRunUsage(kind, id, { terminalSeen: true })
        .then((usage) => saveRunUsage(pageStorage(), kind, id, usage))
        .catch(() => { /* The record keeps no usage; opening it reads it from the service. */ });
    }
  }, [kind, remember, reload]);

  /**
   * Reads one run and rebuilds it. Returns null when it cannot be opened, or when another open
   * started meanwhile.
   */
  const open = useCallback(async (id: string): Promise<T | null> => {
    const ticket = ++openSequence.current;
    const cached = memory.current.get(id);
    if (cached !== undefined) { setActionNotice(null); return cached; }
    const result = readRun(pageStorage(), kind, id);
    if (!result.ok) {
      if (result.failure === "not_found") {
        forget(id);
        if (ticket === openSequence.current) setActionNotice("not_found");
      } else if (!refused(result.failure) && ticket === openSequence.current) setActionNotice("open_failed");
      return null;
    }
    let value: T;
    try { value = decoder.current(result.value); } catch {
      setList((previous) => ({ ...previous, items: previous.items.map((item) => item.id === id ? { ...item, broken: true } : item) }));
      if (ticket === openSequence.current) setActionNotice("invalid");
      return null;
    }
    remember(id, value);
    if (ticket !== openSequence.current) return null;
    setActionNotice(null);
    return value;
  }, [kind, forget, refused, remember]);

  /** Deletes one run, or every run of this kind. Resolves true once this browser no longer has it. */
  const remove = useCallback(async (id?: string): Promise<boolean> => {
    const storage = pageStorage();
    const result = id ? deleteRun(storage, kind, id) : clearRuns(storage, kind);
    if (!result.ok) {
      if (!refused(result.failure)) setActionNotice("delete_failed");
      return false;
    }
    forget(id);
    setActionNotice(null);
    return true;
  }, [kind, forget, refused]);

  const retry = useCallback(async () => {
    setActionNotice(null);
    reload();
  }, [reload]);

  // memoryVersion changes whenever the map does.
  const values = useMemo(() => [...memory.current.values()].reverse(), [memoryVersion]);
  return {
    items: list.available ? list.items : [],
    /** False while the first list is being read. */
    ready: list.ready,
    /** The last list request failed; what is shown may be out of date or empty. */
    readFailed: list.available && list.failed,
    /** This browser keeps no local storage for the page, so there is no history. */
    unavailable: !list.available,
    notice: actionNotice ?? (list.available && list.failed ? "read_failed" as const : null),
    query, setQuery,
    hasMore: list.available && list.next !== null, loadingMore, loadMore,
    /** Results held in memory for this page, newest first. */
    values,
    save, open, remove, retry,
  };
}

export type RunHistory<T> = ReturnType<typeof useRunHistory<T>>;
