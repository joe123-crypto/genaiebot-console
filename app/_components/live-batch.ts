"use client";
import { authFetch } from "@/src/lib/auth-browser";
import type { LiveBatchResponse } from "@/src/lib/live-batch-types";

type Pending = {
  view: string; query: string; signal?: AbortSignal;
  resolve: (value: unknown) => void; reject: (reason: unknown) => void;
};
let readers = 0;
let pending: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
export const batchingEnabled = () => readers > 0;
export function enableLiveBatch() { readers++; return () => { readers = Math.max(0, readers - 1); }; }

export class LiveBatchError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
const abortError = () => new DOMException("Read cancelled.", "AbortError");

export function batchRead<T>(view: string, query: URLSearchParams, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    pending.push({ view, query: query.toString(), signal, resolve: value => resolve(value as T), reject });
    if (!timer) timer = setTimeout(flush, 10);
  });
}

function flush() {
  timer = undefined;
  const queue = pending;
  pending = [];
  let chunk: Pending[] = [];
  let bytes = 0;
  for (const item of queue) {
    const size = JSON.stringify({ id: "1234567890", view: item.view, query: item.query }).length + 1;
    if (chunk.length && (chunk.length === 20 || bytes + size > 15_000)) {
      void send(chunk); chunk = []; bytes = 0;
    }
    chunk.push(item); bytes += size;
  }
  if (chunk.length) void send(chunk);
}

async function send(queue: Pending[]) {
  const active = queue.filter(item => {
    if (!item.signal?.aborted) return true;
    item.reject(abortError());
    return false;
  });
  if (!active.length) return;
  const controller = new AbortController();
  const cancel = () => {
    for (const item of active) if (item.signal?.aborted) item.reject(abortError());
    if (active.every(item => item.signal?.aborted)) controller.abort();
  };
  for (const item of active) item.signal?.addEventListener("abort", cancel, { once: true });
  const groups = new Map<string, { id: string; view: string; query: string; items: Pending[] }>();
  for (const item of active) {
    const key = JSON.stringify([item.view, item.query]);
    const existing = groups.get(key);
    if (existing) existing.items.push(item);
    else groups.set(key, { id: String(groups.size), view: item.view, query: item.query, items: [item] });
  }
  try {
    const response = await authFetch("/api/live/batch", { method: "POST", cache: "no-store",
      signal: controller.signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ requests: [...groups.values()].map(({ id, view, query }) => ({ id, view, query })) }) });
    const value = await response.json() as LiveBatchResponse & { error?: string };
    if (!response.ok) throw new LiveBatchError(value.error || "Live updates unavailable.", response.status);
    if (!Array.isArray(value.results)) throw new LiveBatchError("Invalid live read response.", 502);
    for (const group of groups.values()) {
      const result = value.results.find(item => item.id === group.id);
      for (const item of group.items) {
        if (item.signal?.aborted) continue;
        if (result?.status === 200) item.resolve(result.data);
        else item.reject(new LiveBatchError(result?.error || "Live updates unavailable.", result?.status ?? 502));
      }
    }
  } catch (error) {
    for (const item of active) item.reject(item.signal?.aborted ? abortError() : error);
  } finally {
    for (const item of active) item.signal?.removeEventListener("abort", cancel);
  }
}
