"use client";
import { authFetch } from "@/src/lib/auth-browser";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { batchRead, batchingEnabled, LiveBatchError } from "./live-batch";

export const LIVE_INTERVAL = 30_000;
export function useLivePoll(read: (signal: AbortSignal) => Promise<void>, enabled = true, interval = LIVE_INTERVAL) {
  const callback = useRef(read);
  callback.current = read;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let active: AbortController | undefined;
    let disposed = false;
    let rerun = false;
    const available = () => document.visibilityState === "visible" && navigator.onLine;
    function schedule() {
      clearTimeout(timer);
      if (!disposed && enabled && available()) {
        // Shared page reads enter the same batch even after different network latencies.
        const delay = batchingEnabled() ? interval - Date.now() % interval : interval;
        timer = setTimeout(run, delay);
      }
    }
    async function run() {
      clearTimeout(timer);
      if (disposed || !available() || active) return;
      active = new AbortController();
      try { await callback.current(active.signal); } catch { /* The resource owns its failure state. */ }
      finally { active = undefined; if (rerun && !disposed) { rerun = false; void run(); } else schedule(); }
    }
    function availability() {
      clearTimeout(timer);
      if (!available()) active?.abort(); else if (enabled) void run();
    }
    /** Reads even while paused: `enabled` suspends the interval, not an explicit "this just
     *  changed". A save dispatches this before React re-renders, so the hook is still in its
     *  paused pass -- dropping the listener there meant the page waited a whole interval for
     *  state it had just written itself. */
    function changed() { if (active) { rerun = true; active.abort(); } else void run(); }

    schedule();
    document.addEventListener("visibilitychange", availability);
    window.addEventListener("online", availability);
    window.addEventListener("offline", availability);
    window.addEventListener("genaie:changed", changed);
    return () => { disposed = true; clearTimeout(timer); active?.abort();
      document.removeEventListener("visibilitychange", availability);
      window.removeEventListener("online", availability); window.removeEventListener("offline", availability);
      window.removeEventListener("genaie:changed", changed); };
  }, [enabled, interval]);
}
export function useDebounced<T>(value: T, delay: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const timer = setTimeout(() => setSettled(value), delay); return () => clearTimeout(timer); }, [value, delay]);
  return settled;
}
/** Carries the response status, so a caller can tell a bot that is too old for the
 *  read it asked for (the route passes a 4xx straight through) from one that is
 *  merely synchronizing or down. Still an Error with the same message: callers
 *  that only report `.message` need no change. */
export class LiveError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "LiveError"; }
}
export async function liveFetch<T>(view: string, query: URLSearchParams, signal?: AbortSignal): Promise<T> {
  if (batchingEnabled()) {
    try { return await batchRead<T>(view, query, signal); }
    catch (error) {
      if (error instanceof LiveBatchError) throw new LiveError(error.message, error.status);
      throw error;
    }
  }
  const response = await authFetch(`/api/live/${view}?${query}`, { cache: "no-store", signal });
  if (!response.ok) { const data = await response.json(); throw new LiveError(data.error || "Live updates unavailable.", response.status); }
  return response.json();
}
export function notifyLiveChange() { window.dispatchEvent(new Event("genaie:changed")); }

export function useVisibleIds(root: React.RefObject<HTMLElement | null>, key: string) {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const rows = Array.from(element.querySelectorAll<HTMLElement>("[data-live-id]"));
    const visible = new Set<string>();
    if (typeof IntersectionObserver === "undefined") { setIds(rows.slice(0, 10).map(row => row.dataset.liveId!)); return; }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) { const id = (entry.target as HTMLElement).dataset.liveId!;
        if (entry.isIntersecting) visible.add(id); else visible.delete(id); }
      setIds([...visible]);
    });
    rows.forEach(row => observer.observe(row));
    return () => observer.disconnect();
  }, [root, key]);
  return ids;
}

export function LoadMore({ next, loading, load, scrollRoot, target }: {
  next: string | null | undefined; loading: boolean; load: () => void;
  scrollRoot?: RefObject<HTMLElement | null>; target?: RefObject<HTMLElement | null>;
}) {
  const sentinel = useRef<HTMLDivElement>(null);
  const callback = useRef(load); callback.current = load;
  useEffect(() => {
    const element = target ? target.current : sentinel.current;
    if (!next || loading || !element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) callback.current(); }, { root: scrollRoot?.current ?? null, rootMargin: "100px" });
    observer.observe(element); return () => observer.disconnect();
  }, [next, loading, scrollRoot, target]);
  return <div ref={sentinel} className="card-pad">{next ? <button type="button" className="btn" disabled={loading} onClick={load}>{loading ? "Loading…" : "Load more"}</button> : null}</div>;
}
