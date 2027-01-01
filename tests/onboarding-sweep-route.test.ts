import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The route the cron worker calls to take back unfinished bots. It holds the
 * fleet tick's token and nothing else opens it.
 */

const config = vi.hoisted(() => ({ railway: { templateServiceId: "svc-template" } as Record<string, unknown> | null }));
vi.mock("@/src/config", async (original) => {
  const actual = await original<typeof import("@/src/config")>();
  return Object.defineProperty({ ...actual }, "RAILWAY_PROVISIONING", { get: () => config.railway, enumerable: true });
});
const sweep = vi.hoisted(() => ({ sweepAbandonedBots: vi.fn() }));
vi.mock("@/src/lib/abandoned-bots", () => sweep);

const TICK_TOKEN = "t".repeat(40);
const call = async (token?: string, query = "") => (await import("@/app/api/internal/onboarding/sweep/route")).POST(
  new Request("https://console.example/api/internal/onboarding/sweep" + query, {
    method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {},
  }));

beforeEach(() => {
  vi.resetModules();
  config.railway = { templateServiceId: "svc-template" };
  vi.stubEnv("FLEET_TICK_TOKEN", TICK_TOKEN);
  sweep.sweepAbandonedBots.mockReset();
});

afterEach(() => vi.useRealTimers());

describe("the abandoned-bot sweep route", () => {
  it("skips only duplicates of empty sweeps within four minutes, after auth, and honors force", async () => {
    const empty = { checked: 0, removed: [], activated: [], waiting: [], failed: [] };
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
    sweep.sweepAbandonedBots.mockResolvedValue(empty);
    expect(await (await call(TICK_TOKEN)).json()).toEqual(empty);
    expect((await call("wrong")).status).toBe(401);
    expect(await (await call(TICK_TOKEN)).json()).toEqual({ ...empty, skipped: "recent-empty-sweep" });
    expect(sweep.sweepAbandonedBots).toHaveBeenCalledTimes(1);
    expect(await (await call(TICK_TOKEN, "?force=1")).json()).toEqual(empty);
    expect(sweep.sweepAbandonedBots).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(4 * 60_000);
    expect(await (await call(TICK_TOKEN)).json()).toEqual(empty);
    expect(sweep.sweepAbandonedBots).toHaveBeenCalledTimes(3);
  });

  it("does not skip after an eligible workspace or an error", async () => {
    const summary = { checked: 1, removed: [], activated: [], waiting: ["wlegacy01"], failed: [] };
    sweep.sweepAbandonedBots.mockResolvedValueOnce(summary).mockRejectedValueOnce(new Error("firestore down"))
      .mockResolvedValueOnce(summary);
    expect((await call(TICK_TOKEN)).status).toBe(200);
    expect((await call(TICK_TOKEN)).status).toBe(503);
    expect((await call(TICK_TOKEN)).status).toBe(200);
    expect(sweep.sweepAbandonedBots).toHaveBeenCalledTimes(3);
  });

  it("answers 200 with what the sweep did", async () => {
    const summary = { checked: 1, removed: [{ workspace: "wgone001", reason: "idle", services: ["s"], volumes: ["v"] }],
      activated: [], waiting: [], failed: [] };
    sweep.sweepAbandonedBots.mockResolvedValue(summary);
    const response = await call(TICK_TOKEN);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(summary);
  });

  it("refuses a missing or wrong token, and an unset one, and sweeps nothing", async () => {
    for (const token of [undefined, "x".repeat(40)]) expect((await call(token)).status).toBe(401);
    vi.stubEnv("FLEET_TICK_TOKEN", "");
    expect((await call("")).status).toBe(401);
    expect(sweep.sweepAbandonedBots).not.toHaveBeenCalled();
  });

  it("answers 503 on a console that does not create bots", async () => {
    config.railway = null;
    expect((await call(TICK_TOKEN)).status).toBe(503);
    expect(sweep.sweepAbandonedBots).not.toHaveBeenCalled();
  });

  it("answers 503 when the sweep throws, so the next call tries again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    sweep.sweepAbandonedBots.mockRejectedValue(new Error("firestore down"));
    expect((await call(TICK_TOKEN)).status).toBe(503);
  });
});
