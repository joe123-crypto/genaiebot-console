// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveScheduleView } from "@/app/schedule/_components/live-schedule";
import type { SummaryWarning } from "@/app/schedule/_components/entry-timeline";
import { NO_LINE_AVAILABILITY, lineAvailabilities } from "@/src/domains/line-availability";
import type { WriteCapabilities } from "@/src/lib/types";
import type { WhatsAppAccount } from "@/src/lib/account-types";
const LIVE = { enabled: true, affectsProduction: true, fields: {}, delete: [] };
const calls = vi.hoisted(() => ({ timeline: vi.fn(), availability: vi.fn() }));
vi.mock("@/app/schedule/_components/entry-timeline", () => ({ EntryTimeline: (props: unknown) => { calls.timeline(props); return <p>Timeline</p>; } }));
/* The line store reads the gateway on its own schedule, and has its own tests;
   here it only decides which warning cards there are. */
vi.mock("@/app/_components/use-line-availability", () => ({ useLineAvailability: calls.availability }));
beforeEach(() => { calls.availability.mockReturnValue({ map: NO_LINE_AVAILABILITY, summaries: null }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
const slots = [{ slug: "later", name: "Later", minutes: 900, time: "15:00", accounts: {}, targetCount: 2 },
  { slug: "earlier", name: "Earlier", minutes: 600, time: "10:00", accounts: {}, targetCount: 2 }];
const initial = { revision: "1", date: "2026-11-10", timezone: "Africa/Harare",
  sync: { revision: "1", syncedAt: "2026-11-10T11:00:00Z", stale: false, state: "live" as const }, slots };

it("passes occurrences without time-based row sorting and advances the clock without fetching", async () => {
  vi.useFakeTimers(); const fetch = vi.fn().mockResolvedValue(Response.json({ unchanged: true, revision: "1", sync: { stale: false } })); vi.stubGlobal("fetch", fetch);
  render(<LiveScheduleView initial={initial} writable={false} />);
  expect(screen.getByText("Timeline")).toBeTruthy();
  expect(calls.timeline.mock.lastCall?.[0].slots.map((slot: { slug: string }) => slot.slug)).toEqual(["later", "earlier"]);
  await act(async () => { vi.advanceTimersByTime(15_000); }); expect(fetch).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); }); expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toContain("/api/live/schedule?since=1");
});

/** A poll that lands mid-draft swaps the saved times out from under the editor. The timeline
 * says when it holds a draft, and the page stops asking until the draft is resolved; saving
 * dispatches genaie:changed, which refetches without waiting for the interval. */
it("holds the poll still while the timeline has a draft", async () => {
  vi.useFakeTimers(); const fetch = vi.fn().mockResolvedValue(Response.json({ unchanged: true, revision: "1", sync: { stale: false } })); vi.stubGlobal("fetch", fetch);
  render(<LiveScheduleView initial={initial} writable={false} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(fetch).toHaveBeenCalledTimes(1);

  await act(async () => { calls.timeline.mock.lastCall?.[0].onEditingChange(true); });
  await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
  expect(fetch).toHaveBeenCalledTimes(1);

  await act(async () => { calls.timeline.mock.lastCall?.[0].onEditingChange(false); });
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(fetch).toHaveBeenCalledTimes(2);
});

/** The save's own notifyLiveChange fires before React re-renders, so the hook is still in
 * its paused pass. Dropping the listener there left the page waiting a whole interval for
 * state it had just written. */
it("still refetches on an explicit change while the poll is held", async () => {
  vi.useFakeTimers(); const fetch = vi.fn().mockResolvedValue(Response.json({ unchanged: true, revision: "1", sync: { stale: false } })); vi.stubGlobal("fetch", fetch);
  render(<LiveScheduleView initial={initial} writable={false} />);
  await act(async () => { calls.timeline.mock.lastCall?.[0].onEditingChange(true); });
  await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
  expect(fetch).not.toHaveBeenCalled();

  await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
  expect(fetch).toHaveBeenCalledTimes(1);
});

/** One timeline for both bot generations: the two capabilities arrive as separate reasons so a
 * bot that can move times but not act on entries keeps its drag and save. */
it("reports the two write capabilities separately", () => {
  const writes: WriteCapabilities = { ...LIVE, scheduleEditing: { edit: true } };
  render(<LiveScheduleView initial={{ ...initial, writes }} writable={true} />);
  const props = calls.timeline.mock.lastCall?.[0];
  expect(props.saveUnavailableReason).toBeUndefined();
  expect(props.entriesUnavailableReason).toBe("Deploy the companion bot update for repeat, pause, skip and delete controls.");
});

it("clears both reasons once the bot advertises entry support", () => {
  const writes: WriteCapabilities = { ...LIVE, scheduleEditing: { edit: true, entries: true } };
  render(<LiveScheduleView initial={{ ...initial, writes }} writable={true} />);
  const props = calls.timeline.mock.lastCall?.[0];
  expect(props.saveUnavailableReason).toBeUndefined();
  expect(props.entriesUnavailableReason).toBeUndefined();
});

it("refuses both when the console is read-only", () => {
  render(<LiveScheduleView initial={initial} writable={false} />);
  const props = calls.timeline.mock.lastCall?.[0];
  expect(props.saveUnavailableReason).toBe("The console is in read-only mode.");
  expect(props.entriesUnavailableReason).toBe("The console is in read-only mode.");
});

const account = (id: string, extra: Partial<WhatsAppAccount> = {}): WhatsAppAccount =>
  ({ id, enabled: true, linked: true, running: true, connected: true, ...extra } as WhatsAppAccount);
const summaries = [{ id: "default", groupCount: 180 }, { id: "ads", groupCount: 132 }];
function stopLines() {
  calls.availability.mockReturnValue({ summaries, map: lineAvailabilities({ observedAt: "now", accounts: [
    account("default"),
    account("ads", { enabled: false, running: false, connected: false }),
    account("spare", { connected: false, running: false }),
  ] }, summaries) });
}
const warnings = () => calls.timeline.mock.lastCall?.[0].warnings as SummaryWarning[];
const card = (warning: SummaryWarning) => render(<>{warning.render(null)}</>);

/** "I have no way of knowing that a group is available" -- said on Home as a
 *  card in the warning stack, not as a second card beside the overlaps. */
it("hands the stopped lines to the timeline as a warning card", () => {
  stopLines();
  render(<LiveScheduleView initial={initial} writable={false} />);
  const [lines] = warnings();
  expect(warnings()).toHaveLength(1);
  expect(lines.name).toBe("2 lines not posting");
  expect(lines.count).toBe(2);
  card(lines);
  expect(screen.getByText(/ads is paused\./)).toBeDefined();
  expect(screen.getByText(/spare is disconnected\./)).toBeDefined();
  // `spare` has no row in the lines view, so no count is invented for it.
  expect(screen.getByText("Its groups are not being posted to.")).toBeDefined();
});

it("puts a stale schedule above the stopped lines, and does not repeat it over the timeline", () => {
  stopLines();
  render(<LiveScheduleView initial={{ ...initial, sync: { ...initial.sync, stale: true } }} writable={false} />);
  expect(warnings().map((warning) => warning.key)).toEqual(["sync", "lines:ads,spare"]);
  expect(screen.queryByText(/Configuration is out of date/)).toBeNull();
  card(warnings()[0]);
  expect(screen.getByText(/Configuration is out of date/)).toBeDefined();
});

it("passes no warnings while every line posts and the data is fresh", () => {
  render(<LiveScheduleView initial={initial} writable={false} />);
  expect(warnings()).toEqual([]);
});

it("keeps the sync notice on the page while there is no timeline to stack it in", () => {
  render(<LiveScheduleView initial={null} initialError="The bot is not answering." writable={false} />);
  expect(screen.getByText(/The bot is not answering\./)).toBeDefined();
  expect(calls.timeline).not.toHaveBeenCalled();
});
