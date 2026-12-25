// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { LiveScheduleView } from "@/app/schedule/_components/live-schedule";
import type { SummaryWarning } from "@/app/schedule/_components/entry-timeline";
import { NO_LINE_AVAILABILITY, lineAvailabilities } from "@/src/domains/line-availability";
import type { WriteCapabilities } from "@/src/lib/types";
import type { LiveSchedule } from "@/src/lib/live-types";
import { randomDelivery } from "./random-delivery-fixture";
import { runnerCampaign, runnerResult } from "./random-runner-fixture";
vi.mock("@/app/channels/facebook-actions", () => ({ loadFacebookLines: vi.fn(async () => ({ availability: "off", lines: [] })) }));
vi.mock("@/app/channels/telegram-actions", () => ({ loadTelegramLines: vi.fn(async () => ({ availability: "off", lines: [] })) }));
import type { WhatsAppAccount } from "@/src/lib/account-types";
import { loadFacebookLines } from "@/app/channels/facebook-actions";
import { loadTelegramLines } from "@/app/channels/telegram-actions";
import { facebookLine, telegramLine } from "./fixtures/home-channel-status";
const LIVE = { enabled: true, affectsProduction: true, fields: {}, delete: [] };
const calls = vi.hoisted(() => ({ timeline: vi.fn(), availability: vi.fn(), runnerAdd: vi.fn() }));
vi.mock("@/app/schedule/actions", () => ({ addRandomRunnerCampaignAction: calls.runnerAdd }));
vi.mock("@/app/schedule/_components/entry-timeline", () => ({ EntryTimeline: (props: unknown) => { calls.timeline(props); return <p>Timeline</p>; } }));
/* The line store reads the gateway on its own schedule, and has its own tests;
   here it only decides which warning cards there are. */
vi.mock("@/app/_components/use-line-availability", () => ({ useLineAvailability: calls.availability }));
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
beforeEach(() => {
  calls.availability.mockReturnValue({ map: NO_LINE_AVAILABILITY, summaries: null, accountsHealth: "loading", summariesHealth: "loading" });
  vi.mocked(loadFacebookLines).mockResolvedValue({ availability: "off", lines: [] });
  vi.mocked(loadTelegramLines).mockResolvedValue({ availability: "off", lines: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
const slots = [{ slug: "later", name: "Later", minutes: 900, time: "15:00", accounts: {}, targetCount: 2 },
  { slug: "earlier", name: "Earlier", minutes: 600, time: "10:00", accounts: {}, targetCount: 2 }];
const initial = { revision: "1", date: "2026-11-10", timezone: "Africa/Harare",
  sync: { revision: "1", syncedAt: "2026-11-10T11:00:00Z", stale: false, state: "live" as const }, slots };
/** The page reads the campaigns view once as well, for the two send-safety
 *  warnings that ask about a campaign rather than about its place in the day.
 *  The poll tests are about the schedule poll, so they count only that. */
const polls = (fetch: { mock: { calls: unknown[][] } }) =>
  fetch.mock.calls.filter((call) => String(call[0]).includes("/api/live/schedule")).length;

it.each([
  { enabled: true, effectiveMode: "random", status: "ready" },
  { enabled: true, effectiveMode: "fixed", status: "pending" },
  { enabled: false, effectiveMode: "random", status: "pending" },
] as const)("shows the random dashboard without mounting the timeline for $effectiveMode/$status (enabled=$enabled)", async mode => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ totalClicks: 20, todayClicks: 0 })));
  render(<LiveScheduleView initial={{ ...initial, randomDelivery: { ...randomDelivery, ...mode } }} writable={false} />);
  await act(async () => {});
  expect(screen.getByRole("region", { name: "Today's random delivery" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Campaigns" })).toBeTruthy();
  expect(calls.timeline).not.toHaveBeenCalled();
  expect(screen.queryByText(/on today's timeline/)).toBeNull();
  expect(screen.queryByText("Schedule controls limited")).toBeNull();
  expect(screen.getByText("Groups / chats")).toBeTruthy();
  expect(screen.getByText("Accounts connected")).toBeTruthy();
  expect(screen.getByText("Link clicks")).toBeTruthy();
});

it("shows random delivery without slots and retains sync and channel warnings in one deck", async () => {
  stopLines();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ totalClicks: 20, todayClicks: 0 })));
  render(<LiveScheduleView initial={{ ...initial, slots: undefined, date: undefined, timezone: undefined,
    sync: { ...initial.sync, stale: true }, randomDelivery }} writable={false} />);
  await act(async () => {});
  expect(calls.timeline).not.toHaveBeenCalled();
  expect(screen.queryByText("Loading the live schedule…")).toBeNull();
  expect(document.querySelectorAll(".floating-console-status")).toHaveLength(1);
  expect(document.querySelectorAll(".card-stack-item")).toHaveLength(2);
  expect(screen.getByText("Configuration is out of date.", { exact: false })).toBeTruthy();
  expect(screen.queryByText("Schedule controls limited")).toBeNull();
});

it("uses the fixed timeline when random delivery is fully disabled", () => {
  render(<LiveScheduleView initial={{ ...initial, randomDelivery: { ...randomDelivery, enabled: false, effectiveMode: "fixed" } }} writable={false} />);
  expect(screen.getByText("Timeline")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Today's random delivery" })).toBeNull();
});

it("resumes polling after switching an edited timeline to random and back to fixed", async () => {
  vi.useFakeTimers();
  let schedule: LiveSchedule = initial;
  const fetch = vi.fn(async (url: string) => Response.json(url.includes("/api/live/schedule") ? schedule
    : url.includes("/api/live/campaign-clicks") ? { totalClicks: 20, todayClicks: 0 } : { rows: [] }));
  vi.stubGlobal("fetch", fetch);
  render(<LiveScheduleView initial={initial} writable={false} />);
  await act(async () => { calls.timeline.mock.lastCall?.[0].onEditingChange(true); });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(polls(fetch)).toBe(0);
  schedule = { ...initial, revision: "2", randomDelivery };
  await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
  expect(screen.queryByText("Timeline")).toBeNull();
  expect(screen.getByRole("region", { name: "Today's random delivery" })).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(polls(fetch)).toBe(2);
  schedule = { ...initial, revision: "3", randomDelivery: { ...randomDelivery, enabled: false, effectiveMode: "fixed" } };
  await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
  expect(screen.getByText("Timeline")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(polls(fetch)).toBe(4);
});

it("places a random runner addition at its saved normal-mode time when fixed mode returns", async () => {
  let schedule: LiveSchedule = { ...initial, randomDelivery,
    writes: { ...LIVE, scheduleEditing: { edit: true, entries: true, weekdays: true } } };
  calls.runnerAdd.mockImplementation(async request => {
    const result = runnerResult(request);
    schedule = { ...schedule, revision: "2", slots: result.entries.map(entry => ({ ...entry, name: "Alpha", targetCount: 1, accounts: { default: 1 } })) };
    return result;
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(
    url.includes("/api/live/schedule") ? schedule : url.includes("/api/live/campaigns")
      ? { rows: [runnerCampaign], revision: "campaigns", nextCursor: null, sync: initial.sync }
      : url.includes("/api/live/campaign?") ? { campaign: { ...runnerCampaign, cronEnabled: true, scheduleStatus: "ready" } }
      : { totalClicks: 20, todayClicks: 0 })));
  render(<LiveScheduleView initial={schedule} writable />);
  fireEvent.click(screen.getByRole("button", { name: "Add campaign" }));
  fireEvent.click(await screen.findByRole("radio", { name: /Alpha/ }));
  fireEvent.change(screen.getByLabelText("Time in normal mode"), { target: { value: "11:15" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add to runner" })); });
  expect(calls.runnerAdd).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog", { name: "Add campaign to runner" })).toBeNull();
  expect(screen.queryByText("Timeline")).toBeNull();
  schedule = { ...schedule, revision: "3", randomDelivery: { ...randomDelivery, enabled: false, effectiveMode: "fixed" } };
  await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
  expect(screen.getByText("Timeline")).toBeTruthy();
  expect(calls.timeline.mock.lastCall?.[0].slots).toEqual([expect.objectContaining({ slug: "alpha", time: "11:15", minutes: 675 })]);
});

it("passes occurrences without time-based row sorting and advances the clock without fetching", async () => {
  vi.useFakeTimers(); const fetch = vi.fn().mockResolvedValue(Response.json({ unchanged: true, revision: "1", sync: { stale: false } })); vi.stubGlobal("fetch", fetch);
  render(<LiveScheduleView initial={initial} writable={false} />);
  expect(screen.getByText("Timeline")).toBeTruthy();
  expect(calls.timeline.mock.lastCall?.[0].slots.map((slot: { slug: string }) => slot.slug)).toEqual(["later", "earlier"]);
  await act(async () => { vi.advanceTimersByTime(15_000); }); expect(polls(fetch)).toBe(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); }); expect(polls(fetch)).toBe(1);
  expect(fetch.mock.calls.map((call) => String(call[0]))).toContain("/api/live/schedule?since=1");
});

/** A poll that lands mid-draft swaps the saved times out from under the editor. The timeline
 * says when it holds a draft, and the page stops asking until the draft is resolved; saving
 * dispatches genaie:changed, which refetches without waiting for the interval. */
it("holds the poll still while the timeline has a draft", async () => {
  vi.useFakeTimers(); const fetch = vi.fn().mockResolvedValue(Response.json({ unchanged: true, revision: "1", sync: { stale: false } })); vi.stubGlobal("fetch", fetch);
  render(<LiveScheduleView initial={initial} writable={false} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(polls(fetch)).toBe(1);

  await act(async () => { calls.timeline.mock.lastCall?.[0].onEditingChange(true); });
  await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
  expect(polls(fetch)).toBe(1);

  await act(async () => { calls.timeline.mock.lastCall?.[0].onEditingChange(false); });
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(polls(fetch)).toBe(2);
});

/** The save's own notifyLiveChange fires before React re-renders, so the hook is still in
 * its paused pass. Dropping the listener there left the page waiting a whole interval for
 * state it had just written. */
it("still refetches on an explicit change while the poll is held", async () => {
  vi.useFakeTimers(); const fetch = vi.fn().mockResolvedValue(Response.json({ unchanged: true, revision: "1", sync: { stale: false } })); vi.stubGlobal("fetch", fetch);
  render(<LiveScheduleView initial={initial} writable={false} />);
  await act(async () => { calls.timeline.mock.lastCall?.[0].onEditingChange(true); });
  await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
  expect(polls(fetch)).toBe(0);

  await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
  expect(polls(fetch)).toBe(1);
});

/** Its own read, so a campaigns view that fails costs the two warnings that
 *  need it and leaves the schedule's own warnings standing. */
it("hands the timeline the campaign facts the send-safety warnings need", async () => {
  const fetch = vi.fn().mockImplementation(async (url: string) => Response.json(
    url.includes("/api/live/campaigns")
      ? { rows: [{ slug: "alpha", captionCount: 1 }, { slug: "beta", captionCount: 4 }],
          context: { capSettings: { enabled: false } }, revision: "1", sync: { stale: false } }
      : { unchanged: true, revision: "1", sync: { stale: false } }));
  vi.stubGlobal("fetch", fetch);
  render(<LiveScheduleView initial={initial} writable={false} />);
  await act(async () => {});
  expect(calls.timeline.mock.lastCall?.[0].safetyContext).toEqual({
    capsEnabled: false, captionCounts: { alpha: 1, beta: 4 } });
  expect(fetch.mock.calls.filter((call) => String(call[0]).includes("/api/live/campaigns"))).toHaveLength(1);
});

it("leaves the timeline without that context when the campaigns view fails", async () => {
  const fetch = vi.fn().mockImplementation(async (url: string) => url.includes("/api/live/campaigns")
    ? Response.json({ error: "Unavailable." }, { status: 503 })
    : Response.json({ unchanged: true, revision: "1", sync: { stale: false } }));
  vi.stubGlobal("fetch", fetch);
  render(<LiveScheduleView initial={initial} writable={false} />);
  await act(async () => {});
  expect(calls.timeline.mock.lastCall?.[0].safetyContext).toBeUndefined();
  expect(screen.getByText("Timeline")).toBeTruthy();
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
  calls.availability.mockReturnValue({ accountsHealth: "live", summariesHealth: "live", summaries, map: lineAvailabilities({ observedAt: "now", accounts: [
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
  expect(within(document.querySelector<HTMLElement>(".summary-warning-preview")!).getByText(/ads is paused\./)).toBeDefined();
  expect(screen.getByText("Show all 2 warnings").closest("details")?.open).toBe(false);
  fireEvent.click(screen.getByText("Show all 2 warnings").closest("summary")!);
  const details = screen.getByRole("region", { name: "All warnings" });
  expect(within(details).getByText(/ads is paused\./)).toBeDefined();
  expect(within(details).getByText(/spare is disconnected\./)).toBeDefined();
  // `spare` has no row in the lines view, so no count is invented for it.
  expect(screen.getByText("Its groups are not being posted to.")).toBeDefined();
});

it("puts a stale schedule above the stopped lines, and does not repeat it over the timeline", () => {
  stopLines();
  render(<LiveScheduleView initial={{ ...initial, sync: { ...initial.sync, stale: true } }} writable={false} />);
  expect(warnings().map((warning) => warning.key)).toEqual(["sync", "lines:ads,spare"]);
  expect(screen.queryByText(/Configuration is out of date/)).toBeNull();
  card(warnings()[0]);
  expect(within(document.querySelector<HTMLElement>(".summary-warning-preview")!).getByText(/Configuration is out of date/)).toBeDefined();
});

it("passes no warnings while every line posts and the data is fresh", () => {
  render(<LiveScheduleView initial={initial} writable={false} />);
  expect(warnings()).toEqual([]);
});

it("floats the sync notice even while there is no timeline", () => {
  render(<LiveScheduleView initial={null} initialError="The bot is not answering." writable={false} />);
  expect(screen.getByText(/The bot is not answering\./)).toBeDefined();
  expect(calls.timeline).not.toHaveBeenCalled();
  expect(document.querySelectorAll(".floating-console-status")).toHaveLength(1);
  expect(document.querySelector(".banner")?.closest(".floating-console-status")).not.toBeNull();
});

it("keeps sync and connection warnings in one deck before the timeline loads", () => {
  stopLines();
  render(<LiveScheduleView initial={null} initialError="Schedule unavailable" writable={false} readOnlyReason="Your role can only view the schedule." />);
  expect(document.querySelectorAll(".floating-console-status")).toHaveLength(1);
  expect(document.querySelectorAll(".card-stack-item")).toHaveLength(3);
  expect(within(document.querySelector<HTMLElement>(".floating-console-status")!).getByRole("status").textContent).toContain("Your role can only view the schedule.");
  expect(Array.from(document.querySelectorAll(".banner")).every(banner => banner.closest(".floating-console-status"))).toBe(true);
  expect(screen.getByText("Loading the live schedule…")).toBeDefined();
});

it("uses the member's access reason in the existing capability card", () => {
  render(<LiveScheduleView initial={initial} writable={false} readOnlyReason="Your role can only view the schedule." />);
  expect(calls.timeline.mock.lastCall?.[0].saveUnavailableReason).toBe("Your role can only view the schedule.");
  expect(document.querySelector(".banner")).toBeNull();
});

it("shares one channel read between counts and warnings, updates sign-outs, and clears recovered warnings", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ unchanged: true, revision: "1", sync: initial.sync })));
  vi.mocked(loadFacebookLines).mockResolvedValue({ availability: "on", lines: [facebookLine({ signedIn: false })] });
  vi.mocked(loadTelegramLines).mockResolvedValue({ availability: "on", lines: [telegramLine({ hasSession: false })] });
  render(<LiveScheduleView initial={initial} writable={false} />);
  await act(async () => {});
  expect(loadFacebookLines).toHaveBeenCalledTimes(1);
  expect(loadTelegramLines).toHaveBeenCalledTimes(1);
  expect(warnings().map(warning => warning.key)).toEqual(["facebook:fb-shop", "telegram:tg-shop"]);
  const status = calls.timeline.mock.lastCall?.[0].summary.props.channels;
  expect(status.facebook.lines[0].signedIn).toBe(false);
  expect(status.telegram.lines[0].hasSession).toBe(false);

  vi.mocked(loadFacebookLines).mockResolvedValue({ availability: "error", lines: [], detail: "Unavailable" });
  vi.mocked(loadTelegramLines).mockResolvedValue({ availability: "on", lines: [telegramLine()] });
  await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
  expect(warnings().map(warning => warning.name)).toEqual(["Channel status unavailable"]);
  expect(calls.timeline.mock.lastCall?.[0].summary.props.channels.facebook.health).toBe("stale");

  vi.mocked(loadFacebookLines).mockResolvedValue({ availability: "on", lines: [facebookLine()] });
  await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
  expect(warnings()).toEqual([]);
});

it("does not present a stale WhatsApp connection as a current stopped-line warning", () => {
  stopLines();
  calls.availability.mockReturnValue({ ...calls.availability(), accountsHealth: "stale" });
  render(<LiveScheduleView initial={initial} writable={false} />);
  expect(warnings().map(warning => warning.name)).toEqual(["Channel status unavailable"]);
});
