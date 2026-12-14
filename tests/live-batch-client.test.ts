// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { batchRead, enableLiveBatch, batchingEnabled } from "@/app/_components/live-batch";
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
it("coalesces and deduplicates reads without sharing subscriber cancellation", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    return Response.json({ results: body.requests.map((q: { id: string; view: string }) => ({ id: q.id, status: 200, data: q.view })) });
  });
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  const cancelled = batchRead("groups", new URLSearchParams(), controller.signal).catch(e => e.name);
  const first = batchRead("groups", new URLSearchParams());
  const second = batchRead("groups", new URLSearchParams());
  const navigation = batchRead("navigation", new URLSearchParams());
  controller.abort();
  await vi.advanceTimersByTimeAsync(10);
  expect(await cancelled).toBe("AbortError");
  expect(await first).toBe("groups"); expect(await second).toBe("groups"); expect(await navigation).toBe("navigation");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetch.mock.calls[0][1].body as string).requests).toHaveLength(2);
});
it("enables batching only while the live shell is mounted", () => {
  const stop = enableLiveBatch(); expect(batchingEnabled()).toBe(true); stop(); expect(batchingEnabled()).toBe(false);
});
it("keeps large query batches below the server envelope limit", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    expect((init.body as string).length).toBeLessThan(16_384);
    const body = JSON.parse(init.body as string);
    return Response.json({ results: body.requests.map((q: { id: string }) => ({ id: q.id, status: 200, data: true })) });
  });
  vi.stubGlobal("fetch", fetch);
  const reads = Array.from({ length: 20 }, (_, i) => batchRead("groups", new URLSearchParams({ q: String(i) + "x".repeat(4000) })));
  await vi.advanceTimersByTimeAsync(10);
  expect(await Promise.all(reads)).toHaveLength(20);
  expect(fetch.mock.calls.length).toBeGreaterThan(1);
});
