// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetLineAvailability, useLineAvailability } from "@/app/_components/use-line-availability";
import { groupLine, lineStopped } from "@/src/domains/line-availability";

const poll = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/app/_components/use-live", async importOriginal => ({
  ...await importOriginal<typeof import("@/app/_components/use-live")>(),
  useLivePoll: poll.run,
}));

const line = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, enabled: true, linked: true, running: true, connected: true, ...extra });
const accounts = [line("default"), line("ads", { enabled: false, running: false, connected: false })];
const lines = [{ id: "default", groupCount: 180 }, { id: "ads", groupCount: 132 }];

/** What the store currently holds, read through the hook itself. */
let seen: ReturnType<typeof useLineAvailability> | null = null;
function Consumer() {
  seen = useLineAvailability();
  return null;
}

function serve(reply: (path: string) => Promise<Response>) {
  const fetch = vi.fn((path: string) => reply(path));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const ok = (value: unknown) => Promise.resolve({ ok: true, json: async () => value } as Response);
const fails = () => Promise.resolve({ ok: false, json: async () => ({ error: "no" }) } as Response);
const good = (path: string) => path === "/api/account-membership" ? ok({ lines }) : ok({ observedAt: "now", accounts });

beforeEach(() => { resetLineAvailability(); seen = null; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); resetLineAvailability(); });

describe("the one shared read of the gateway's lines", () => {
  it("serves every consumer on screen from a single read", async () => {
    // The bot's console bridge takes two concurrent requests in total, and the
    // Groups table, its unassigned panel and a campaign's assignments can all
    // be mounted at once.
    const fetch = serve(good);
    render(<><Consumer /><Consumer /><Consumer /></>);
    await waitFor(() => expect(seen?.map.readable).toBe(true));
    expect(fetch.mock.calls.filter(([path]) => path === "/api/accounts")).toHaveLength(1);
    expect(lineStopped(groupLine(seen!.map, "ads"))).toBe(true);
    expect(seen?.summaries).toEqual(lines);
  });

  it("holds every line as unknown until the first good read", () => {
    serve(fails);
    render(<Consumer />);
    expect(seen?.map.readable).toBe(false);
    expect(seen?.summaries).toBeNull();
  });

  it("keeps the last good answer when a later read fails", async () => {
    // The gateway answers 409 while another line action runs and sleeps
    // overnight. Rows must not flicker between available and not.
    serve(good);
    render(<Consumer />);
    await waitFor(() => expect(seen?.map.readable).toBe(true));

    serve(fails);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30_000);
    await act(async () => { await poll.run.mock.lastCall?.[0](); });
    expect(seen?.map.readable).toBe(true);
    expect(lineStopped(groupLine(seen!.map, "ads"))).toBe(true);
    expect(seen?.accountsHealth).toBe("stale");
    expect(seen?.summariesHealth).toBe("stale");
  });

  it("tracks account and membership failures separately, then recovers", async () => {
    serve(path => path === "/api/account-membership" ? ok({ lines }) : fails());
    render(<Consumer />);
    await waitFor(() => expect(seen?.summariesHealth).toBe("live"));
    expect(seen?.accountsHealth).toBe("error");
    serve(path => path === "/api/account-membership" ? fails() : ok({ observedAt: "now", accounts }));
    await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
    expect(seen?.accountsHealth).toBe("live");
    expect(seen?.summariesHealth).toBe("stale");
    expect(seen?.summaries).toEqual(lines);
    serve(good);
    await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
    expect(seen?.summariesHealth).toBe("live");
  });

  it("refreshes immediately on a change, once across all consumers, bypassing the throttle", async () => {
    const fetch = serve(good);
    render(<><Consumer /><Consumer /><Consumer /></>);
    await waitFor(() => expect(seen?.accountsHealth).toBe("live"));
    await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
    expect(fetch.mock.calls.filter(([path]) => path === "/api/accounts")).toHaveLength(2);
    expect(fetch.mock.calls.filter(([path]) => path === "/api/account-membership")).toHaveLength(2);
  });

  it("does not accept malformed group counts as a smaller complete total", async () => {
    serve(path => path === "/api/account-membership" ? ok({ lines: [...lines, { id: "broken", groupCount: -1 }] })
      : ok({ observedAt: "now", accounts }));
    render(<Consumer />);
    await waitFor(() => expect(seen?.accountsHealth).toBe("live"));
    expect(seen?.summariesHealth).toBe("error");
    expect(seen?.summaries).toBeNull();
  });

  it("marks a retained roster stale as soon as its discovery lease expires", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    serve(path => path === "/api/account-membership" ? ok({ lines, roster: { validUntil: new Date(now + 1000).toISOString() } })
      : ok({ observedAt: "now", accounts }));
    render(<Consumer />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(seen?.summariesHealth).toBe("live");
    await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
    expect(seen?.summariesHealth).toBe("stale");
    expect(seen?.summaries).toEqual(lines);
    expect(seen?.accountsHealth).toBe("live");
  });

  it("treats a payload it does not recognise as nothing read", async () => {
    // An absent `enabled` would otherwise read as a paused line and hide rows
    // on the strength of a field that was never sent.
    serve(path => path === "/api/account-membership" ? ok({ lines })
      : ok({ observedAt: "now", accounts: [{ id: "default", connected: true }] }));
    render(<Consumer />);
    await waitFor(() => expect(seen?.summaries).toEqual(lines));
    expect(seen?.map.readable).toBe(false);
  });

  it("gives up the read when the last consumer goes", async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", vi.fn((path: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {});
    }));
    const view = render(<><Consumer /><Consumer /></>);
    expect(signals.length).toBeGreaterThan(0);
    // One consumer leaving must not cancel the read the other is waiting on.
    view.rerender(<Consumer />);
    expect(signals.every(signal => !signal.aborted)).toBe(true);
    view.unmount();
    expect(signals.every(signal => signal.aborted)).toBe(true);
  });
});
