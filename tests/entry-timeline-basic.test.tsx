// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { SummaryWarningCard } from "@/app/_components/summary-warning";
import { EntryTimeline } from "@/app/schedule/_components/entry-timeline";
import type { DaySlot } from "@/src/domains/schedule";
import { lineAvailability } from "@/src/domains/line-availability";

const mock = vi.hoisted(() => ({ save: vi.fn(), saveTimes: vi.fn(), notify: vi.fn() }));
vi.mock("@/app/schedule/actions", () => ({ saveScheduleEntriesAction: mock.save, saveScheduleAction: mock.saveTimes }));
vi.mock("@/app/_components/use-live", () => ({ notifyLiveChange: mock.notify }));

const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
/** A slot exactly as a bot without entry support sends it: no entryId, no paused/skipped/
 * deleted/recurrence/confirmed. Everything entry-only is absent, not false. */
function basic(slug: string, minutes: number, extra: Partial<DaySlot> = {}): DaySlot {
  return { slug, minutes, time: clock(minutes), name: slug, accounts: { default: 5 }, targetCount: 5,
    scheduleEdit: { revision: "a".repeat(64), editable: true, status: "ready", confirmedMinutes: minutes }, ...extra } as DaySlot;
}
const ENTRIES_OFF = "Deploy the companion bot update for repeat, pause, skip and delete controls.";
const props = { slots: [basic("alpha", 540), basic("beta", 900)], nowMinutes: 480, date: "2026-11-10",
  timezone: "Africa/Harare", entriesUnavailableReason: ENTRIES_OFF };
const bar = (name = "Alpha run 1 start time") => screen.getByRole("slider", { name });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const mount = (over: Partial<ComponentProps<typeof EntryTimeline>> = {}) => render(<EntryTimeline {...props} {...over} />);
const overlappingSlots = (count: number) => Array.from({ length: count }, (_, index) => basic(`campaign-${index}`, 540 + index * 5));
const drag = (element: HTMLElement, pixels: number) => {
  fireEvent.pointerDown(element, { button: 0, clientX: 500 });
  fireEvent.pointerMove(element, { clientX: 500 + pixels });
  fireEvent.pointerUp(element, { clientX: 500 + pixels });
};

beforeAll(() => {
  class TestPointerEvent extends MouseEvent { pointerId = 1; }
  Object.assign(window, { PointerEvent: TestPointerEvent });
  Object.assign(globalThis, { PointerEvent: TestPointerEvent });
  // One minute per pixel, so a drag reads as the minutes it moves.
  HTMLElement.prototype.getBoundingClientRect = () => ({ width: 1440, height: 20, top: 0, left: 0, right: 1440, bottom: 20, x: 0, y: 0, toJSON() {} });
});
beforeEach(() => {
  mock.saveTimes.mockImplementation(async (request: { changes: { slug: string; time: string }[] }) => ({ ok: true,
    campaigns: request.changes.map((change) => ({ slug: change.slug,
      minutes: Number(change.time.slice(0, 2)) * 60 + Number(change.time.slice(3)),
      scheduleEdit: { revision: "b".repeat(64), editable: true, status: "ready", confirmedMinutes: Number(change.time.slice(0, 2)) * 60 + Number(change.time.slice(3)) } })) }));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

describe("a bot without entry support", () => {
  it("offers only the start time, not the entry actions", () => {
    mount(); fireEvent.click(bar());
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.getByLabelText("Start time")).toBeDefined();
    for (const name of ["Pause", "Skip this day", "Copy", "Paste daily repeat", "Delete scheduled run"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.getByText(ENTRIES_OFF)).toBeDefined();
  });

  it("still moves a bar by pointer, snapping to five minutes", () => {
    mount(); drag(bar(), 32);
    expect(bar().getAttribute("aria-valuenow")).toBe("570");
  });

  it("still steps by arrow key and cannot leave the day", () => {
    mount();
    fireEvent.keyDown(bar(), { key: "ArrowRight" }); expect(bar().getAttribute("aria-valuenow")).toBe("545");
    fireEvent.keyDown(bar(), { key: "ArrowRight", shiftKey: true }); expect(bar().getAttribute("aria-valuenow")).toBe("546");
    fireEvent.keyDown(bar(), { key: "Home" }); expect(bar().getAttribute("aria-valuenow")).toBe("0");
    fireEvent.keyDown(bar(), { key: "ArrowLeft" }); expect(bar().getAttribute("aria-valuenow")).toBe("0");
    fireEvent.keyDown(bar(), { key: "End" }); expect(bar().getAttribute("aria-valuenow")).toBe("1435");
  });

  it("opens the options on a click but not at the end of a drag", () => {
    mount(); const element = bar();
    drag(element, 30); fireEvent.click(element);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(element);
    expect(screen.getByRole("dialog")).toBeDefined();
  });

  it("saves moved rows through the per-campaign action, not the entries action", async () => {
    mount(); fireEvent.keyDown(bar(), { key: "ArrowRight" }); click("Save changes");
    await waitFor(() => expect(mock.notify).toHaveBeenCalledOnce());
    expect(mock.save).not.toHaveBeenCalled();
    expect(mock.saveTimes).toHaveBeenCalledWith({ date: "2026-11-10", timezone: "Africa/Harare",
      changes: [{ slug: "alpha", time: "09:05", expectedRevision: "a".repeat(64) }] });
    expect(screen.getByText("Times saved and confirmed by the scheduler.")).toBeDefined();
    expect(bar().getAttribute("aria-valuenow")).toBe("545");
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });

  it("keeps the draft when the reply is lost", async () => {
    mock.saveTimes.mockRejectedValueOnce(new Error("lost reply"));
    mount(); fireEvent.keyDown(bar(), { key: "ArrowRight" }); click("Save changes");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("may have been saved"));
    expect(bar().getAttribute("aria-valuenow")).toBe("545");
    expect(screen.getByRole("button", { name: "Reset" })).toBeDefined();
  });

  it("keeps a refusal's reason and the draft behind it", async () => {
    mock.saveTimes.mockResolvedValueOnce({ ok: false, detail: "Conflict" });
    mount(); fireEvent.keyDown(bar(), { key: "ArrowRight" }); click("Save changes");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Conflict"));
    expect(bar().getAttribute("aria-valuenow")).toBe("545");
  });

  it("refuses to save over a schedule that moved underneath the draft", () => {
    const view = mount(); fireEvent.keyDown(bar(), { key: "ArrowRight" });
    view.rerender(<EntryTimeline {...props} slots={props.slots.map((row) => ({ ...row, scheduleEdit: { ...row.scheduleEdit!, revision: "c".repeat(64) } }))} />);
    expect(screen.getByRole("alert").textContent).toContain("The schedule changed while you were editing");
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
  });

  /** The bot checks one expectedRevision per change, so a draft that only moves Alpha has no
   * stake in Beta. Digesting the whole day made an unrelated campaign's revision -- which the
   * bot rotates on any save of its own -- disable Save and the entry actions for good. */
  it("ignores a revision bump on a campaign the draft never touched", () => {
    const view = mount(); fireEvent.keyDown(bar(), { key: "ArrowRight" });
    view.rerender(<EntryTimeline {...props} slots={props.slots.map((row) => row.slug === "beta"
      ? { ...row, scheduleEdit: { ...row.scheduleEdit!, revision: "c".repeat(64) } } : row)} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("reports unsaved changes so the page can hold the poll still", () => {
    const onEditingChange = vi.fn();
    mount({ onEditingChange });
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
    fireEvent.keyDown(bar(), { key: "ArrowRight" });
    expect(onEditingChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText("Unsaved changes")).toBeDefined();
    click("More about Day timeline");
    expect(within(screen.getByRole("dialog", { name: "About Day timeline" })).getByText(/live updates pause while you edit/)).toBeDefined();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    click("Reset");
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
  });

  /** A draft that no longer differs from the server is not unsaved work. Holding the poll for
   * one stopped updates for the rest of the session while the page said "Saved schedule." */
  it("releases the poll when an edit is undone back to the saved time", () => {
    const onEditingChange = vi.fn();
    mount({ onEditingChange });
    fireEvent.keyDown(bar(), { key: "ArrowRight" });
    expect(onEditingChange).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(bar(), { key: "ArrowLeft" });
    expect(bar().getAttribute("aria-valuenow")).toBe("540");
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByText("Live updates are paused while you have unsaved changes.")).toBeNull();
  });

  /** Holding the poll while a reply is lost would deadlock: `dirty` is measured against the
   * server's slots, and only a poll refreshes those. Reset is barred by `locked` there too. */
  it("releases the poll while a save reply is uncertain", async () => {
    const onEditingChange = vi.fn();
    mock.save.mockRejectedValueOnce(new Error("lost reply"));
    mount({ onEditingChange, entriesUnavailableReason: undefined });
    fireEvent.keyDown(bar(), { key: "ArrowRight" });
    expect(onEditingChange).toHaveBeenLastCalledWith(true);
    click("Save changes");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("may have been saved"));
    await waitFor(() => expect(onEditingChange).toHaveBeenLastCalledWith(false));
    expect(screen.getByRole("button", { name: "Retry original request" })).toBeDefined();
  });

  /** The regression this mode was most likely to hide: entry bots report the last confirmed run
   * as `confirmed`, older ones only as scheduleEdit.confirmedMinutes. Reading one and not the
   * other dropped pending runs out of the status line entirely. */
  it("uses scheduleEdit.confirmedMinutes for a pending run", () => {
    mount({ slots: [basic("alpha", 600, { scheduleEdit: { revision: "a".repeat(64), editable: true, status: "pending", confirmedMinutes: 540 } })], nowMinutes: 545 });
    expect(screen.getByText(/Last confirmed: 09:00/)).toBeDefined();
    expect(screen.getByText(/Alpha could still be sending/)).toBeDefined();
  });

  /** The confirmed time drives the status line, but the bar is still drawn at the unconfirmed
   * time, so highlighting it would call a run active an hour before it starts. */
  it("does not mark a bar drawn at an unconfirmed time as running", () => {
    mount({ slots: [basic("alpha", 600, { scheduleEdit: { revision: "a".repeat(64), editable: true, status: "pending", confirmedMinutes: 540 } })], nowMinutes: 545 });
    expect(screen.getByText(/Alpha could still be sending/)).toBeDefined();
    expect(bar().getAttribute("aria-valuenow")).toBe("600");
    expect(bar().className).not.toContain("is-running");
  });

  it("still marks a bar running when it is drawn at the time that is running", () => {
    mount({ slots: [basic("alpha", 540, { targetCount: 51 })], nowMinutes: 545 });
    expect(bar().className).toContain("is-running");
  });

  it("drops a pending run with no confirmed time from the day's status", () => {
    mount({ slots: [basic("alpha", 600, { scheduleEdit: { revision: "a".repeat(64), editable: true, status: "pending", confirmedMinutes: null } })], nowMinutes: 545 });
    expect(screen.getByText(/No confirmed run on this day/)).toBeDefined();
    expect(screen.getByText(/The day's runs are over/)).toBeDefined();
  });

  it("leaves a row the bot cannot edit alone, and says why", () => {
    mount({ slots: [basic("alpha", 540, { scheduleEdit: { revision: "a".repeat(64), editable: false, status: "ready", confirmedMinutes: 540, reason: "Multiple daily start times cannot be dragged." } })] });
    fireEvent.keyDown(bar(), { key: "ArrowRight" });
    expect(bar().getAttribute("aria-valuenow")).toBe("540");
    expect(bar().getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Multiple daily start times cannot be dragged.")).toBeDefined();
  });

  /** A slot with no edit contract would otherwise send expectedRevision "" and earn a
   * misleading "Invalid schedule change." from the action. */
  it("treats a row with no edit contract as uneditable", () => {
    const slot = { ...basic("alpha", 540) }; delete (slot as { scheduleEdit?: unknown }).scheduleEdit;
    mount({ slots: [slot as DaySlot] });
    fireEvent.keyDown(bar(), { key: "ArrowRight" });
    expect(bar().getAttribute("aria-valuenow")).toBe("540");
    expect(bar().getAttribute("aria-disabled")).toBe("true");
  });

  /** The guardrail's whole point: a time that would stack two runs on one line
   *  cannot be dragged to in the first place, so the card never has to report
   *  one the operator just made. */
  it("will not let a drag put two runs on one line at the same time", () => {
    // alpha runs 09:00 and takes ~75m for 51 groups, so it holds the default
    // line, plus a quiet half hour each side, until 10:45.
    mount({ slots: [basic("alpha", 540, { targetCount: 51, accounts: { default: 51 } }), basic("beta", 780)] });
    fireEvent.keyDown(bar("Beta run 1 start time"), { key: "PageDown" });
    fireEvent.keyDown(bar("Beta run 1 start time"), { key: "PageDown" });
    expect(Number(bar("Beta run 1 start time").getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(645);
    expect(screen.queryByText(/can still be sending at/)).toBeNull();
  });

  it("lets a campaign on another line sit at the same minute", () => {
    mount({ slots: [basic("alpha", 540, { targetCount: 51, accounts: { default: 51 } }),
      basic("beta", 780, { accounts: { ads: 5 } })] });
    fireEvent.keyDown(bar("Beta run 1 start time"), { key: "PageDown" });
    fireEvent.keyDown(bar("Beta run 1 start time"), { key: "PageDown" });
    fireEvent.keyDown(bar("Beta run 1 start time"), { key: "PageDown" });
    fireEvent.keyDown(bar("Beta run 1 start time"), { key: "PageDown" });
    expect(bar("Beta run 1 start time").getAttribute("aria-valuenow")).toBe("540");
  });

  /** The jump has to be legible, or it reads as the screen misbehaving. */
  it("draws the times a run may not take, and only while it is being moved", () => {
    const busy = [basic("alpha", 540, { targetCount: 51, accounts: { default: 51 } }), basic("beta", 780)];
    const view = mount({ slots: busy });
    expect(view.container.querySelectorAll(".timeline-blocked")).toHaveLength(0);

    fireEvent.click(bar("Beta run 1 start time"));
    const bands = view.container.querySelectorAll('[data-campaign="beta"] .timeline-blocked');
    expect(bands).toHaveLength(1);
    expect(bands[0].getAttribute("title")).toBe("Alpha is on the default line then");
    expect(view.container.querySelectorAll('[data-campaign="alpha"] .timeline-blocked')).toHaveLength(0);
  });

  it("says which run is holding a drag back", () => {
    const view = mount({ slots: [basic("alpha", 540, { targetCount: 51, accounts: { default: 51 } }), basic("beta", 780)] });
    const beta = bar("Beta run 1 start time");
    fireEvent.pointerDown(beta, { button: 0, clientX: 780 });
    fireEvent.pointerMove(beta, { clientX: 640 });
    // The sentence interpolates the run, the line and the time, so it reaches
    // the DOM as several text nodes.
    expect(view.container.textContent).toContain("Kept clear of Alpha, which is on the default line until 10:15.");
    expect(beta.getAttribute("aria-valuenow")).toBe("490");
    fireEvent.pointerUp(beta, { clientX: 640 });
    expect(view.container.textContent).not.toContain("Kept clear of Alpha");
  });

  it("names the line a schedule saved this way puts at risk", () => {
    mount({ slots: [basic("alpha", 540, { targetCount: 51, accounts: { default: 51 } }), basic("beta", 600)] });
    expect(screen.getByText("This schedule puts a WhatsApp line at risk.")).toBeDefined();
    const preview = document.querySelector<HTMLElement>(".summary-warning-preview")!;
    const overlap = within(preview).getByText(/can still be sending at/).textContent ?? "";
    expect(overlap).toContain("the default line");
    expect(overlap).toContain("10:15");
    expect(overlap).toMatch(/one message on the line about every \d+ s/);
  });

  it("hides the floating deck when healthy and shows it when a warning arrives", () => {
    const view = mount({ entriesUnavailableReason: undefined, slots: [basic("alpha", 540), basic("beta", 780)] });
    expect(screen.queryByRole("group", { name: "Schedule statuses" })).toBeNull();
    view.rerender(<EntryTimeline {...props} entriesUnavailableReason={undefined} slots={[basic("alpha", 540), basic("beta", 550)]} />);
    expect(screen.getByRole("group", { name: "Schedule statuses" })).toBeDefined();
    expect(within(document.querySelector<HTMLElement>(".summary-warning-preview")!).getByText(/can still be sending at/)).toBeDefined();
  });

  it("keeps a single warning preview even when five warnings are present", () => {
    const view = mount({ slots: overlappingSlots(6) });
    const preview = view.container.querySelector<HTMLElement>(".summary-warning-preview")!;
    expect(within(preview).getAllByText(/can still be sending at/)).toHaveLength(1);
    expect(screen.getByText("Show all 5 warnings").closest("details")?.open).toBe(false);
  });

  it("stacks line and overlap warnings outside the timeline and pages through them", () => {
    const lines = { key: "lines:ads", name: "1 line not posting", count: 1,
      render: (pager: React.ReactNode) => <SummaryWarningCard heading="1 line not posting" rows={["ads is paused."]} pager={pager} /> };
    mount({ entriesUnavailableReason: undefined, slots: overlappingSlots(3), warnings: [lines] });
    const stack = screen.getByRole("group", { name: "Schedule statuses" });
    const [front, back] = stack.querySelectorAll<HTMLElement>(".card-stack-item");
    expect(front.textContent).toContain("ads is paused.");
    expect(back.textContent).toContain("This schedule puts a WhatsApp line at risk.");
    expect(back.getAttribute("aria-hidden")).toBe("true");
    expect(stack.closest(".day-timeline")).toBeNull();
    expect(screen.getByText("1 of 2")).toBeDefined();
    fireEvent.click(back);
    expect(back.dataset.depth).toBe("0");
    expect(screen.getByText("2 of 2")).toBeDefined();
  });

  it("does not reserve timeline space for a healthy saved status", () => {
    const view = mount({ entriesUnavailableReason: undefined });
    expect(screen.queryByRole("group", { name: "Schedule statuses" })).toBeNull();
    expect(view.container.querySelector(".timeline-feedback, .schedule-warnings")).toBeNull();
  });

  it("shows unsaved and saving states, then expires a confirmed save after five seconds", async () => {
    vi.useFakeTimers();
    let finish!: (value: unknown) => void;
    mock.save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mount({ entriesUnavailableReason: undefined });
    fireEvent.keyDown(bar(), { key: "ArrowRight" });
    expect(screen.getByText("Unsaved changes")).toBeDefined();
    click("Save changes");
    expect(screen.getByText("Saving schedule")).toBeDefined();
    await act(async () => finish({ ok: true, entries: [{ ...props.slots[0], minutes: 545, time: "09:05" }] }));
    expect(screen.getByText("Schedule saved")).toBeDefined();
    act(() => vi.advanceTimersByTime(4999));
    expect(screen.getByText("Schedule saved")).toBeDefined();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole("group", { name: "Schedule statuses" })).toBeNull();
  });

  it("keeps scheduler confirmation pending until a live update confirms the saved run", async () => {
    vi.useFakeTimers();
    const updated = { ...props.slots[0], minutes: 545, time: "09:05" };
    mock.save.mockResolvedValueOnce({ ok: true, entries: [{ ...updated, scheduleEdit: { ...updated.scheduleEdit!, status: "pending" } }] });
    const view = mount({ entriesUnavailableReason: undefined });
    fireEvent.keyDown(bar(), { key: "ArrowRight" });
    await act(async () => click("Save changes"));
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByText("Scheduler updates pending")).toBeDefined();
    view.rerender(<EntryTimeline {...props} entriesUnavailableReason={undefined} slots={[updated, props.slots[1]]} />);
    expect(screen.queryByText("Scheduler updates pending")).toBeNull();
    expect(screen.getByText("Schedule saved")).toBeDefined();
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.queryByRole("group", { name: "Schedule statuses" })).toBeNull();
  });

  it("keeps save errors visible beyond the success timeout", async () => {
    vi.useFakeTimers();
    mock.save.mockResolvedValueOnce({ ok: false, detail: "Conflict" });
    mount({ entriesUnavailableReason: undefined });
    fireEvent.keyDown(bar(), { key: "ArrowRight" });
    await act(async () => click("Save changes"));
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByRole("alert").textContent).toBe("Conflict");
  });

  it("discloses the remaining warnings and closes with Escape", () => {
    mount({ slots: overlappingSlots(9) });
    const preview = document.querySelector<HTMLElement>(".summary-warning-preview")!;
    const toggle = screen.getByText("Show all 9 warnings").closest("summary")!;
    const disclosure = toggle.closest("details")!;

    expect(within(preview).getAllByText(/can still be sending at/)).toHaveLength(1);
    expect(disclosure.open).toBe(false);

    fireEvent.click(toggle);
    expect(disclosure.open).toBe(true);
    const extra = screen.getByRole("region", { name: "All warnings" });
    const warnings = within(extra).getAllByText(/can still be sending at/);
    expect(warnings).toHaveLength(8);
    expect(warnings[0].textContent).toContain("Campaign 0");
    expect(warnings[7].textContent).toContain("Campaign 7");

    extra.focus();
    fireEvent.keyDown(extra, { key: "Escape" });
    expect(disclosure.open).toBe(false);
    expect(document.activeElement).toBe(toggle);
  });

  it("keeps the disclosure open through warning updates and resets after the warnings clear", () => {
    const slots = overlappingSlots(9);
    const view = mount({ slots, entriesUnavailableReason: undefined });
    fireEvent.click(screen.getByText("Show all 9 warnings").closest("summary")!);

    view.rerender(<EntryTimeline {...props} entriesUnavailableReason={undefined} slots={slots.slice(0, 8)} />);
    const extra = screen.getByRole("region", { name: "All warnings" });
    expect(extra.closest("details")?.open).toBe(true);
    expect(within(extra).getAllByText(/can still be sending at/)).toHaveLength(7);

    view.rerender(<EntryTimeline {...props} entriesUnavailableReason={undefined} slots={props.slots} />);
    expect(view.container.querySelector("summary")).toBeNull();

    view.rerender(<EntryTimeline {...props} entriesUnavailableReason={undefined} slots={slots} />);
    expect(screen.getByText("Show all 9 warnings").closest("details")?.open).toBe(false);
  });

  it("keeps the counts beside the overlap card in both states", () => {
    mount({ summary: <p>three counts</p>, slots: [basic("alpha", 540, { targetCount: 51 }), basic("beta", 660)] });
    expect(screen.getByText("three counts").parentElement?.className).toBe("schedule-summary");
    fireEvent.keyDown(bar("Beta run 1 start time"), { key: "PageDown" });
    expect(screen.getByText("three counts").parentElement?.className).toBe("schedule-summary");
  });

  it("offers the save switched off, and says why", () => {
    mount({ saveUnavailableReason: "The console is in read-only mode." });
    fireEvent.keyDown(bar(), { key: "ArrowRight" });
    expect(bar().getAttribute("aria-valuenow")).toBe("540");
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("The console is in read-only mode.")).toBeDefined();
  });

  it("preserves a draft across a clock refresh", () => {
    const view = mount(); fireEvent.keyDown(bar(), { key: "ArrowRight" });
    view.rerender(<EntryTimeline {...props} nowMinutes={481} />);
    expect(bar().getAttribute("aria-valuenow")).toBe("545");
    expect(screen.getByRole("button", { name: "Reset" })).toBeDefined();
  });

  it("draws a bar to its duration and labels a run that spills past midnight", () => {
    const view = mount({ slots: [basic("alpha", 1430, { targetCount: 51 })] });
    // 51 groups take ~75m, so a 23:50 start finishes after midnight.
    expect(view.container.querySelector(".timeline-range")?.textContent).toContain("(+1 day)");
    expect(bar().style.width).not.toBe("");
  });

  describe("with a WhatsApp line disconnected", () => {
    const status = (connected: boolean) => lineAvailability({ enabled: true, linked: true, running: false, connected });
    const lines = (adsConnected: boolean) => ({ lines: new Map([["default", status(true)], ["ads", status(adsConnected)]]), readable: true, observedAt: null });
    const split = (slug: string, minutes: number) => basic(slug, minutes, { accounts: { default: 3, ads: 2 } });

    it("draws the run to the groups that will still post, and says how many will not", () => {
      const view = mount({ slots: [split("alpha", 540)], lines: lines(false) });
      // 3 groups: 900 + 120 + 36 s (17.6m, shown rounded up), so 09:18 rather than 09:20 for all 5.
      expect(bar().getAttribute("aria-valuetext")).toBe("09:00, to 09:18 at worst");
      expect(view.container.querySelector(".timeline-entry-name")?.textContent).toBe("Alpha · 5 groups · 2 not posting");
    });

    it("draws the full run while every line is connected", () => {
      const view = mount({ slots: [split("alpha", 540)], lines: lines(true) });
      expect(bar().getAttribute("aria-valuetext")).toBe("09:00, to 09:20 at worst");
      expect(view.container.querySelector(".timeline-entry-name")?.textContent).toBe("Alpha · 5 groups");
    });

    it("draws no bar for a run whose every group is on the disconnected line, but keeps its options", () => {
      const view = mount({ slots: [basic("alpha", 540, { accounts: { ads: 5 } }), basic("beta", 900)], lines: lines(false) });
      expect(screen.queryByRole("slider", { name: "Alpha run 1 start time" })).toBeNull();
      expect(screen.getByRole("button", { name: "Alpha run 1 options" })).toBeDefined();
      expect(view.container.querySelector('[data-campaign="alpha"] .timeline-range')?.textContent).toBe("· line disconnected");
      expect(view.container.querySelector('[data-campaign="alpha"] .timeline-entry-name')?.textContent).toBe("Alpha · 5 groups");
    });

    it("keeps a draft when a line changes state underneath it", () => {
      const view = mount({ slots: [split("alpha", 540)], lines: lines(true) });
      fireEvent.keyDown(bar(), { key: "ArrowRight" });
      view.rerender(<EntryTimeline {...props} slots={[split("alpha", 540)]} lines={lines(false)} />);
      expect(bar().getAttribute("aria-valuetext")).toBe("09:05, to 09:23 at worst");
      expect(screen.getByRole("button", { name: "Reset" })).toBeDefined();
    });
  });

  it("has nothing to save until a bar has moved", async () => {
    mount();
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(bar(), { key: "ArrowRight" });
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(false);
    click("Reset");
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {});
    expect(mock.saveTimes).not.toHaveBeenCalled();
  });
});
