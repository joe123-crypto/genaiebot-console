import { campaign } from "./fixtures/campaign-detail";
import { randomDelivery } from "./random-delivery-fixture";
import type { CampaignRow } from "@/src/lib/live-types";
import type { ScheduleEntriesRequest, ScheduleEntriesResult } from "@/src/lib/types";

export const runnerCampaign: CampaignRow = { ...campaign, slug: "alpha", name: "Alpha", source: "console", captionCount: 1,
  enabled: false, storeEnabled: true, cronEnabled: false, scheduleStatus: "ready", cron: "", hour: null, minute: null,
  scheduleMinutes: null, randomDelivery,
  scheduleEdit: { revision: "a".repeat(64), editable: false, status: "ready", confirmedMinutes: null },
};
export const runnerRequest: ScheduleEntriesRequest = { operationId: "runner-request", date: "2026-12-25", timezone: "Africa/Harare",
  changes: [{ slug: "alpha", entryId: "new-run", expectedRevision: "a".repeat(64), create: true, time: "11:15", weekdays: [0, 2],
    paused: false, skipped: false, deleted: false }] };

export function runnerResult(input: ScheduleEntriesRequest): { ok: true } & ScheduleEntriesResult {
  const weekday = (new Date(`${input.date}T12:00:00Z`).getUTCDay() + 6) % 7;
  return { ok: true, operationId: input.operationId, entries: input.changes.map(change => ({
    slug: change.slug, entryId: change.entryId, time: change.time, minutes: Number(change.time.slice(0, 2)) * 60 + Number(change.time.slice(3)),
    paused: false, skipped: false, deleted: false, campaignEnabled: true, confirmed: null,
    occursOnDate: (change.weekdays ?? [0, 1, 2, 3, 4, 5, 6]).includes(weekday),
    recurrence: { timezone: input.timezone, weekdays: change.weekdays ?? [0, 1, 2, 3, 4, 5, 6] },
    scheduleEdit: { revision: "b".repeat(64), editable: true, status: "pending", confirmedMinutes: null },
  })) };
}
