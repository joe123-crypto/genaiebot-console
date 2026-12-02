// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EntryTimeline } from "@/app/schedule/_components/entry-timeline";
import { firstSafeStart, PREFERRED_START, clashes } from "@/src/domains/schedule";
import type { DaySlot } from "@/src/domains/schedule";
import type { ScheduleEntriesRequest } from "@/src/lib/types";
import type { CampaignRow } from "@/src/lib/live-types";

const mock = vi.hoisted(() => ({ save: vi.fn(), saveTimes: vi.fn(), notify: vi.fn(), added: [] as CampaignRow[] }));
vi.mock("@/app/schedule/actions", () => ({ saveScheduleEntriesAction: mock.save, saveScheduleAction: mock.saveTimes }));
vi.mock("@/app/_components/use-live", () => ({ notifyLiveChange: mock.notify }));
/** The dialog itself is the picker's business and is covered by its own tests.
 *  Standing in for it here keeps these tests on what the timeline does with the
 *  campaigns that come back: where it puts them, and what it then saves. */
vi.mock("@/app/schedule/_components/add-campaigns", () => ({
  AddCampaigns: ({ exclude, disabled, onAdd }: { exclude: string[]; disabled?: boolean; onAdd: (rows: CampaignRow[]) => void }) =>
    <button type="button" disabled={disabled} data-exclude={exclude.join(",")}
      onClick={() => onAdd(mock.added)}>Add campaigns</button>,
}));

function slot(slug: string, entryId: string, minutes: number, accounts: Record<string, number> = { default: 5 }): DaySlot {
  return { slug, entryId, minutes, time: `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`,
    name: slug, accounts, targetCount: Object.values(accounts).reduce((a, b) => a + b, 0),
    paused: false, skipped: false, deleted: false, campaignEnabled: true,
    recurrence: { timezone: "Africa/Harare", weekdays: [0, 1, 2, 3, 4, 5, 6] },
    confirmed: { minutes, paused: false, skipped: false, deleted: false },
    scheduleEdit: { revision: "a".repeat(64), editable: true, status: "ready", confirmedMinutes: minutes } };
}

/** A campaign as the live campaigns view reports one with no runs: switched on
 *  by the operator, but `enabled: false` because it posts nothing. */
function row(slug: string, over: Partial<CampaignRow> = {}): CampaignRow {
  return { slug, name: slug, enabled: false, storeEnabled: true, cronEnabled: false,
    cron: "", hour: null, minute: null, timezone: "Africa/Harare", targetCount: 4,
    accounts: { default: 4 }, weeklyCount: 0, source: "console", error: null,
    scheduleEdit: { revision: "c".repeat(64), editable: false, reason: "Use the independent schedule entry controls.", status: "ready", confirmedMinutes: null },
    installer: "", script: "", failureAlertTo: "", legacyNames: [], timeoutSeconds: 7200,
    tracking: {}, captionCount: 1, ...over } as CampaignRow;
}

const props = { slots: [slot("beta", "primary", 900)], nowMinutes: 480, date: "2026-11-11", timezone: "Africa/Harare" };
const mount = (extra = {}) => render(<EntryTimeline {...props} {...extra} />);
const add = () => fireEvent.click(screen.getByRole("button", { name: "Add campaigns" }));
const bars = () => screen.getAllByRole("slider").map((element) => Number(element.getAttribute("aria-valuenow")));

beforeAll(() => {
  class TestPointerEvent extends MouseEvent { pointerId = 1; }
  Object.assign(window, { PointerEvent: TestPointerEvent });
  Object.assign(globalThis, { PointerEvent: TestPointerEvent });
  HTMLElement.prototype.getBoundingClientRect = () => ({ width: 1440, height: 34, top: 0, left: 0, right: 1440, bottom: 34, x: 0, y: 0, toJSON() {} });
});
beforeEach(() => {
  mock.added = [row("fruit-trees")];
  mock.save.mockImplementation(async (request: ScheduleEntriesRequest) => ({ ok: true, operationId: request.operationId,
    entries: request.changes.map((change) => { const minutes = Number(change.time.slice(0, 2)) * 60 + Number(change.time.slice(3));
      return { ...slot(change.slug, change.entryId, minutes), ...change,
        confirmed: { minutes, paused: change.paused, skipped: change.skipped, deleted: change.deleted },
        scheduleEdit: { revision: "b".repeat(64), editable: true, status: "ready", confirmedMinutes: minutes } }; }) }));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("putting a campaign on the day", () => {
  it("offers only campaigns that are not already on the timeline", () => {
    mount();
    expect(screen.getByRole("button", { name: "Add campaigns" }).getAttribute("data-exclude")).toBe("beta");
  });

  it("places a chosen campaign at a safe time off the hour and saves it as a new run", async () => {
    mount();
    expect(bars()).toEqual([900]);
    add();
    const placed = bars().filter((minutes) => minutes !== 900);
    expect(placed).toHaveLength(1);
    // Not midnight, and never on the hour: the bot refuses a cron minute of 0.
    expect(placed[0] % 60).not.toBe(0);
    expect(placed[0]).toBeGreaterThanOrEqual(PREFERRED_START);

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mock.save).toHaveBeenCalled());
    const request: ScheduleEntriesRequest = mock.save.mock.calls[0][0];
    expect(request.changes).toHaveLength(1);
    const change = request.changes[0];
    expect(change.slug).toBe("fruit-trees");
    expect(change.create).toBe(true);
    expect(change.deleted).toBe(false);
    // A created run must not claim the primary id, and must quote the revision
    // the campaign row served -- the entries revision the bot checks.
    expect(change.entryId).not.toBe("primary");
    expect(change.expectedRevision).toBe("c".repeat(64));
  });

  it("reads the operator's own switch, not whether the campaign is posting", () => {
    // A campaign with no runs reports enabled:false because it posts nothing.
    // Reading that as the switch would mark a switched-on campaign "off" and
    // drop its bar out of the overlap maths.
    mount();
    add();
    expect(screen.queryByText(/Campaign off/)).toBeNull();

    cleanup();
    mock.added = [row("switched-off", { storeEnabled: false })];
    mount();
    add();
    expect(screen.getByText(/Campaign off/)).toBeTruthy();
  });

  it("keeps two campaigns added together apart", () => {
    mock.added = [row("one"), row("two")];
    mount();
    add();
    const placed = bars().filter((minutes) => minutes !== 900);
    expect(placed).toHaveLength(2);
    expect(new Set(placed).size).toBe(2);
  });

  it("cannot add while the bot refuses entry writes", () => {
    mount({ entriesUnavailableReason: "Deploy the companion bot update." });
    expect((screen.getByRole("button", { name: "Add campaigns" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("firstSafeStart", () => {
  const candidate = slot("new", "x", 0, { default: 60 });
  it("never lands on the hour", () => {
    for (let from = 0; from < 1440; from += 5) {
      expect(firstSafeStart(candidate, [], from) % 60).not.toBe(0);
    }
  });

  it("steps past a run it would share a line with", () => {
    const busy = slot("busy", "primary", PREFERRED_START, { default: 60 });
    const minutes = firstSafeStart(candidate, [busy]);
    const placed = { ...candidate, minutes };
    expect(clashes([busy, placed])).toEqual([]);
  });

  it("ignores a run on a line it does not touch", () => {
    const elsewhere = slot("ads-only", "primary", PREFERRED_START, { ads: 60 });
    expect(firstSafeStart(candidate, [elsewhere])).toBe(PREFERRED_START + 5);
  });

  it("still gives a time when the day is full, so there is a bar to drag", () => {
    // One run per line, long enough that nothing fits anywhere.
    const hogs = Array.from({ length: 24 }, (_, hour) => slot(`hog-${hour}`, "primary", hour * 60, { default: 200 }));
    const minutes = firstSafeStart(candidate, hogs);
    expect(minutes % 60).not.toBe(0);
    expect(minutes).toBeGreaterThanOrEqual(0);
    expect(minutes).toBeLessThan(1440);
  });
});
