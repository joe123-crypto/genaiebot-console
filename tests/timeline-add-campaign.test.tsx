// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EntryTimeline } from "@/app/schedule/_components/entry-timeline";
import { AddCampaignDialog } from "@/app/schedule/_components/add-campaign-dialog";
import { campaign } from "./fixtures/campaign-detail";
import type { CampaignRow } from "@/src/lib/live-types";
import type { ScheduleEntriesRequest } from "@/src/lib/types";
import type { DaySlot } from "@/src/domains/schedule";

const mocks = vi.hoisted(() => ({ rows: [] as CampaignRow[], page: vi.fn(), more: vi.fn(), save: vi.fn() }));
vi.mock("@/app/_components/live-page", () => ({ SyncNotice: () => null, useLivePage: (...args: unknown[]) => {
  mocks.page(...args);
  return { rows: mocks.rows, page: { nextCursor: "next-page" }, loading: false, loadMore: mocks.more };
} }));
vi.mock("@/app/schedule/actions", () => ({ saveScheduleEntriesAction: mocks.save, saveScheduleAction: vi.fn() }));
const row: CampaignRow = { ...campaign, slug: "beta", name: "Beta", hour: null, scheduleMinutes: null,
  enabled: false, storeEnabled: false, captionCount: 1, targetCount: 6, accounts: { default: 6 },
  scheduleEdit: { revision: "a".repeat(64), editable: false, status: "ready", confirmedMinutes: null } };
const props = { slots: [] as DaySlot[], date: "2026-12-03", timezone: "Africa/Harare", nowMinutes: 480 };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
function fill(time = "15:15") {
  fireEvent.click(screen.getByRole("radio", { name: /Beta/ }));
  fireEvent.change(screen.getByLabelText("Posting time"), { target: { value: time } });
}
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
beforeEach(() => {
  vi.clearAllMocks(); mocks.rows = [row];
  mocks.save.mockImplementation(async (request: ScheduleEntriesRequest) => ({ ok: true, operationId: request.operationId,
    entries: request.changes.map(change => ({ ...change, minutes: Number(change.time.slice(0, 2)) * 60 + Number(change.time.slice(3)),
      occursOnDate: (change.weekdays ?? [0, 1, 2, 3, 4, 5, 6]).includes(3), campaignEnabled: false,
      recurrence: { timezone: props.timezone, weekdays: change.weekdays ?? [0, 1, 2, 3, 4, 5, 6] }, confirmed: null,
      scheduleEdit: { revision: "b".repeat(64), editable: true, status: "pending", confirmedMinutes: null } })) }));
});
afterEach(cleanup);

describe("adding campaigns to the timeline", () => {
  it("adds a first run as a draft, retains its off switch, and saves the selected recurrence", async () => {
    render(<EntryTimeline {...props} />);
    click("Add campaign"); fill(); click("Add to timeline");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("slider", { name: "Beta run 1 start time" }).getAttribute("aria-valuenow")).toBe("915");
    expect(screen.getByText(/Campaign off/)).toBeTruthy();
    expect(mocks.save).not.toHaveBeenCalled();
    click("Save changes");
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
    expect(mocks.save.mock.calls[0][0].changes[0]).toMatchObject({ slug: "beta", create: true, time: "15:15", expectedRevision: "a".repeat(64), weekdays: [0, 1, 2, 3, 4, 5, 6] });
    expect(mocks.save.mock.calls[0][0].changes[0]).not.toHaveProperty("enabled");
  });
  it("shows an off-day addition outside the day bars and saves it", async () => {
    render(<EntryTimeline {...props} />); click("Add campaign"); fill();
    fireEvent.change(screen.getByLabelText("Repeat"), { target: { value: "weekdays" } });
    const weekdays = within(screen.getByRole("group", { name: "Posting weekdays" }));
    for (const day of ["Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) fireEvent.click(weekdays.getByLabelText(day));
    click("Add to timeline");
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByRole("region", { name: "Schedules outside this day" }).textContent).toContain("Mon");
    click("Save changes");
    await waitFor(() => expect(screen.getByText("Saved schedules outside this day")).toBeTruthy());
    expect(mocks.save.mock.calls[0][0].changes[0].weekdays).toEqual([0]);
  });
  it("cancel, Escape and Reset preserve the saved timeline and restore focus", () => {
    render(<EntryTimeline {...props} />);
    const trigger = screen.getByRole("button", { name: "Add campaign" }); trigger.focus(); click("Add campaign"); fill(); click("Cancel");
    expect(document.activeElement).toBe(trigger); expect(screen.queryByRole("slider")).toBeNull();
    click("Add campaign"); fireEvent(screen.getByRole("dialog"), new Event("cancel", { bubbles: true, cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    click("Add campaign"); fill(); click("Add to timeline"); click("Reset");
    expect(screen.queryByRole("slider")).toBeNull(); expect(mocks.save).not.toHaveBeenCalled();
  });
  it("rejects shared-line conflicts without adjusting the chosen time", () => {
    const existing: DaySlot = { slug: "alpha", name: "Alpha", minutes: 915, time: "15:15", targetCount: 6, accounts: { default: 6 } };
    mocks.rows = [{ ...row, storeEnabled: true }];
    render(<EntryTimeline {...props} slots={[existing]} />); click("Add campaign"); fill(); click("Add to timeline");
    expect(screen.getByRole("alert").textContent).toContain("overlaps");
    expect((screen.getByLabelText("Posting time") as HTMLInputElement).value).toBe("15:15");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("can add another run for a scheduled campaign and retry the same uncertain request", async () => {
    const existing: DaySlot = { ...row, minutes: 555, time: "09:15", entryId: "primary", campaignEnabled: false,
      scheduleEdit: { revision: "c".repeat(64), editable: true, status: "ready", confirmedMinutes: 555 } };
    mocks.save.mockResolvedValueOnce({ ok: false, uncertain: true, detail: "Reply lost" });
    render(<EntryTimeline {...props} slots={[existing]} />); click("Add campaign"); fill(); click("Add to timeline");
    expect(screen.getAllByRole("slider")).toHaveLength(2); click("Save changes");
    await screen.findByText("Reply lost");
    expect((screen.getByRole("button", { name: "Add campaign" }) as HTMLButtonElement).disabled).toBe(true);
    click("Retry original request");
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.calls[1][0]).toBe(mocks.save.mock.calls[0][0]);
    expect(mocks.save.mock.calls[0][0].changes[0].expectedRevision).toBe("c".repeat(64));
  });
  it("gates additions for older bots", () => {
    render(<EntryTimeline {...props} addUnavailableReason="Upgrade the bot" />);
    expect((screen.getByRole("button", { name: "Add campaign" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("campaign scheduling dialog", () => {
  it("searches the complete campaign directory, loads more, and retains a selection across searches", async () => {
    const add = vi.fn();
    const view = render(<AddCampaignDialog timezone={props.timezone} close={vi.fn()} add={add} />);
    fill(); click("Load more"); expect(mocks.more).toHaveBeenCalledTimes(1); expect(add).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Search campaigns"), { target: { value: "another" } });
    await waitFor(() => expect(mocks.page).toHaveBeenLastCalledWith("campaigns", null, "q=another", expect.any(Function), expect.any(Object)));
    mocks.rows = [];
    view.rerender(<AddCampaignDialog timezone={props.timezone} close={vi.fn()} add={add} />);
    expect(screen.getByText(/Selected: Beta/)).toBeTruthy(); click("Add to timeline");
    expect(add).toHaveBeenCalledWith(row, "15:15", [0, 1, 2, 3, 4, 5, 6]);
  });
  it("requires a campaign, non-hour time and at least one weekday", () => {
    render(<AddCampaignDialog timezone={props.timezone} close={vi.fn()} add={vi.fn()} />);
    expect((screen.getByRole("button", { name: "Add to timeline" }) as HTMLButtonElement).disabled).toBe(true);
    fill("15:00");
    expect(screen.getByText(/not on the hour/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Add to timeline" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Posting time"), { target: { value: "15:15" } });
    fireEvent.change(screen.getByLabelText("Repeat"), { target: { value: "weekdays" } });
    for (const input of within(screen.getByRole("group", { name: "Posting weekdays" })).getAllByRole("checkbox")) fireEvent.click(input);
    expect((screen.getByRole("button", { name: "Add to timeline" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Posting time and weekdays in Africa\/Harare/)).toBeTruthy();
  });
});
