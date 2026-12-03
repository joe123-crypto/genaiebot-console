import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/src/config", async original => ({ ...await original<object>() }));
import { getLiveView } from "@/src/lib/live-client";
afterEach(() => vi.unstubAllGlobals());
it("never falls back to full-directory endpoints or retries a missing live endpoint", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ error: "not found" }, { status: 404 })); vi.stubGlobal("fetch", fetch);
  await expect(getLiveView("groups")).rejects.toMatchObject({ status: 404 });
  expect(fetch).toHaveBeenCalledTimes(1); expect(fetch.mock.calls[0][0]).toContain("/live/groups?");
});

it("accepts independent click reports without requiring a membership lease", async () => {
  const report = { total: 7, today: 2 };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(report)));
  await expect(getLiveView("campaign-clicks")).resolves.toEqual(report);
});
