import { beforeEach, expect, it, vi } from "vitest";
import { TEST_ACTOR } from "./auth-fixture";
import { runnerCampaign, runnerRequest, runnerResult } from "./random-runner-fixture";
import { randomDelivery } from "./random-delivery-fixture";
import type { ScheduleEntriesRequest } from "@/src/lib/types";

const mock = vi.hoisted(() => ({ enabled: true, capabilities: vi.fn(), campaign: vi.fn(), save: vi.fn(), revalidate: vi.fn(), denial: vi.fn() }));
vi.mock("@/src/config", async original => ({ ...await original<object>(), get WRITES_ENABLED() { return mock.enabled; } }));
vi.mock("next/cache", () => ({ revalidatePath: mock.revalidate }));
vi.mock("@/src/lib/workspace-guard", () => ({ writeDenial: mock.denial }));
vi.mock("@/src/lib/bot-client", async original => ({ ...await original<object>(), getCapabilities: mock.capabilities,
  getCampaignPayload: mock.campaign, saveScheduleEntries: mock.save }));
import { addRandomRunnerCampaignAction } from "@/app/schedule/actions";
import { BotUnavailableError, WriteRefusedError } from "@/src/lib/bot-client";

const writes = { enabled: true, affectsProduction: true, fields: {}, delete: [], scheduleEditing: { edit: true, entries: true, weekdays: true } };
beforeEach(() => {
  vi.resetAllMocks(); mock.enabled = true;
  mock.denial.mockResolvedValue(null);
  mock.capabilities.mockResolvedValue(writes);
  mock.campaign.mockResolvedValue({ campaign: runnerCampaign });
  mock.save.mockImplementation(async (input: ScheduleEntriesRequest) => runnerResult(input));
});

it("adds an enabled unscheduled campaign with its normal-mode time and off-day weekdays", async () => {
  const result = await addRandomRunnerCampaignAction(runnerRequest);
  expect(result).toMatchObject({ ok: true, entries: [{ occursOnDate: false, time: "11:15", recurrence: { weekdays: [0, 2] } }] });
  expect(mock.campaign).toHaveBeenCalledWith("alpha", runnerRequest.date, { fresh: true });
  expect(mock.save).toHaveBeenCalledWith(runnerRequest, { by: TEST_ACTOR });
  expect(runnerCampaign.enabled).toBe(false); // Computed posting state is false until a run exists.
  expect(mock.revalidate.mock.calls.flat()).toEqual(expect.arrayContaining(["/", "/schedule", "/campaigns", "/campaigns/alpha"]));
});

it.each([
  { cronEnabled: true, hour: null, scheduleMinutes: null }, // Another weekday is still enrolled.
  { cronEnabled: true, enabled: false }, // Paused/skipped runs are not new enrollments.
  { scheduleStatus: "pending" },
  { scheduleEdit: { ...runnerCampaign.scheduleEdit!, status: "pending" } },
  { storeEnabled: false },
  { storeEnabled: undefined },
  { cronEnabled: undefined },
  { scheduleEdit: undefined },
  { error: "Campaign unavailable" },
])("refuses unavailable, duplicate, or unverified campaigns: %j", async change => {
  mock.campaign.mockResolvedValue({ campaign: { ...runnerCampaign, ...change } });
  expect(await addRandomRunnerCampaignAction(runnerRequest)).toMatchObject({ ok: false });
  expect(mock.save).not.toHaveBeenCalled();
});

it.each([
  { enabled: false, effectiveMode: "fixed", status: "ready" },
  { enabled: true, effectiveMode: "fixed", status: "pending" },
  { enabled: false, effectiveMode: "random", status: "pending" },
] as const)("refuses new additions during a mode change or fixed mode: %j", async mode => {
  mock.campaign.mockResolvedValue({ campaign: { ...runnerCampaign, randomDelivery: { ...randomDelivery, ...mode } } });
  expect(await addRandomRunnerCampaignAction(runnerRequest)).toMatchObject({ ok: false });
  expect(mock.save).not.toHaveBeenCalled();
});

it("refuses invalid requests, workspace restrictions, read-only access, and older bots", async () => {
  const change = runnerRequest.changes[0];
  for (const input of [
    { ...runnerRequest, changes: [] }, { ...runnerRequest, timezone: "UTC" }, { ...runnerRequest, date: "2026-02-30" },
    ...[{ time: "11:00" }, { weekdays: [] }, { weekdays: undefined }, { create: false }, { paused: true }, { skipped: true }, { deleted: true }]
      .map(patch => ({ ...runnerRequest, changes: [{ ...change, ...patch }] })),
    { ...runnerRequest, changes: [change, { ...change, entryId: "another" }] },
  ]) expect(await addRandomRunnerCampaignAction(input)).toMatchObject({ ok: false });
  expect(mock.capabilities).not.toHaveBeenCalled();
  mock.enabled = false;
  expect(await addRandomRunnerCampaignAction(runnerRequest)).toMatchObject({ ok: false });
  mock.enabled = true;
  mock.denial.mockResolvedValueOnce({ ok: false, detail: "Your role can only view the schedule." });
  expect(await addRandomRunnerCampaignAction(runnerRequest)).toMatchObject({ ok: false, detail: expect.stringContaining("role") });
  mock.capabilities.mockResolvedValue({ ...writes, scheduleEditing: { edit: true } });
  expect(await addRandomRunnerCampaignAction(runnerRequest)).toMatchObject({ ok: false });
  expect(mock.save).not.toHaveBeenCalled();
});

it("does not write after a failed fresh read and distinguishes uncertain submissions", async () => {
  mock.campaign.mockRejectedValueOnce(new BotUnavailableError("Unavailable"));
  expect(await addRandomRunnerCampaignAction(runnerRequest)).toMatchObject({ ok: false, uncertain: false });
  expect(mock.save).not.toHaveBeenCalled();
  mock.save.mockRejectedValueOnce(new WriteRefusedError("Conflict", [], 409));
  expect(await addRandomRunnerCampaignAction(runnerRequest)).toMatchObject({ ok: false, uncertain: false, receiptChecked: true });
  mock.save.mockRejectedValueOnce(new BotUnavailableError("Reply lost"));
  expect(await addRandomRunnerCampaignAction(runnerRequest)).toMatchObject({ ok: false, uncertain: true });
  mock.save.mockRejectedValueOnce(new WriteRefusedError("Rate limited", [], 429));
  expect(await addRandomRunnerCampaignAction(runnerRequest)).toMatchObject({ ok: false, receiptChecked: false });
});

it("passes the original operation through after a revision change so the receipt can replay", async () => {
  mock.campaign.mockResolvedValue({ campaign: { ...runnerCampaign, storeEnabled: false, cronEnabled: true,
    randomDelivery: { ...randomDelivery, enabled: false, effectiveMode: "fixed" },
    scheduleEdit: { ...runnerCampaign.scheduleEdit!, revision: "b".repeat(64) } } });
  expect(await addRandomRunnerCampaignAction(runnerRequest)).toMatchObject({ ok: true });
  expect(mock.save.mock.calls[0][0]).toBe(runnerRequest);
});

it("lets the bot's revision precondition reject a concurrent addition without replacing its request", async () => {
  let current = runnerCampaign;
  let creations = 0;
  mock.campaign.mockImplementation(async () => ({ campaign: current }));
  mock.save.mockImplementation(async (input: ScheduleEntriesRequest) => {
    if (input.changes[0].expectedRevision !== current.scheduleEdit!.revision) throw new WriteRefusedError("The schedule changed", [], 409);
    creations++;
    current = { ...current, cronEnabled: true, scheduleEdit: { ...current.scheduleEdit!, revision: "b".repeat(64) } };
    return runnerResult(input);
  });
  const second = { ...runnerRequest, operationId: "concurrent-request", changes: [{ ...runnerRequest.changes[0], entryId: "concurrent-run" }] };
  const results = await Promise.all([addRandomRunnerCampaignAction(runnerRequest), addRandomRunnerCampaignAction(second)]);
  expect(results.map(result => result.ok)).toEqual([true, false]);
  expect(creations).toBe(1);
  expect(mock.save.mock.calls[1][0]).toBe(second);
});
