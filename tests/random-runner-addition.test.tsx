// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { useRandomRunnerAddition } from "@/app/schedule/_components/use-random-runner-addition";
import { RandomDeliveryDashboard } from "@/app/schedule/_components/random-delivery-dashboard";
import { ConsoleStatusCards } from "@/app/_components/console-status";
import { randomDelivery } from "./random-delivery-fixture";
import { runnerCampaign, runnerResult } from "./random-runner-fixture";
import type { CampaignRow, LiveSchedule } from "@/src/lib/live-types";
import type { WriteGate } from "@/src/lib/write-capabilities";
import type { SaveScheduleEntriesOutcome } from "@/app/schedule/actions";

const mock = vi.hoisted(() => ({ save: vi.fn(), changed: vi.fn(), fetch: vi.fn(), rows: [] as CampaignRow[], stale: false, error: undefined as string | undefined }));
vi.mock("@/app/schedule/actions", () => ({ addRandomRunnerCampaignAction: mock.save }));
vi.mock("@/app/_components/use-live", () => ({
  notifyLiveChange: mock.changed, liveFetch: mock.fetch, useLivePoll: vi.fn(), useDebounced: (value: string) => value, LoadMore: () => null,
}));
vi.mock("@/app/_components/live-page", async original => ({ ...await original<object>(), SyncNotice: () => null,
  useLivePage: () => ({ rows: mock.rows, page: { sync: { stale: mock.stale } }, error: mock.error, loading: false }),
}));

const initial: LiveSchedule = { revision: "1", date: "2026-12-25", timezone: "Africa/Harare", slots: [], randomDelivery,
  sync: { revision: "1", stale: false, state: "live", syncedAt: "2026-12-25T09:00:00Z" } };
function Harness({ data = initial, gate = { allowed: true }, unavailableReason }: { data?: LiveSchedule; gate?: WriteGate; unavailableReason?: string }) {
  const runner = useRandomRunnerAddition({ data, gate, unavailableReason });
  return <><RandomDeliveryDashboard delivery={data.randomDelivery!} summary={null} action={runner.action} />
    {runner.dialog}<ConsoleStatusCards cards={runner.statuses} />
    {runner.unresolvedReason ? <p data-testid="unresolved">{runner.unresolvedReason}</p> : null}</>;
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
function fill(time = "11:15") {
  click("Add campaign");
  fireEvent.click(screen.getByRole("radio", { name: /Alpha/ }));
  fireEvent.change(screen.getByLabelText("Time in normal mode"), { target: { value: time } });
}
function details() { fireEvent.click(screen.getByText("Show details").closest("summary")!); }
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
beforeEach(() => {
  vi.clearAllMocks(); mock.rows = [runnerCampaign]; mock.stale = false; mock.error = undefined;
  mock.save.mockImplementation(async input => runnerResult(input));
  mock.fetch.mockResolvedValue({ campaign: { ...runnerCampaign, cronEnabled: true, scheduleStatus: "pending" } });
});
afterEach(cleanup);

it("requires a normal-mode time and saves selected weekdays directly, without overlap checks", async () => {
  render(<Harness data={{ ...initial, slots: [{ slug: "other", name: "Other", minutes: 675, time: "11:15", targetCount: 1, accounts: { default: 1 } }] }} />);
  click("Add campaign");
  fireEvent.click(screen.getByRole("radio", { name: /Alpha/ }));
  expect((screen.getByRole("button", { name: "Add to runner" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Time in normal mode"), { target: { value: "11:00" } });
  expect(screen.getByText(/not on the hour/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Add to runner" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Time in normal mode"), { target: { value: "11:15" } });
  fireEvent.change(screen.getByLabelText("Repeat"), { target: { value: "weekdays" } });
  const days = within(screen.getByRole("group", { name: "Posting weekdays" }));
  for (const day of ["Tue", "Thu", "Fri", "Sat", "Sun"]) fireEvent.click(days.getByLabelText(day));
  click("Add to runner");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add campaign to runner" })).toBeNull());
  expect(mock.save).toHaveBeenCalledTimes(1);
  expect(mock.save.mock.calls[0][0]).toMatchObject({ date: initial.date, timezone: "Africa/Harare", changes: [{
    slug: "alpha", create: true, time: "11:15", weekdays: [0, 2], expectedRevision: "a".repeat(64),
    paused: false, skipped: false, deleted: false,
  }] });
  expect(mock.save.mock.calls[0][0].changes[0]).not.toHaveProperty("enabled");
  expect(mock.changed).toHaveBeenCalled();
  expect(screen.getByText(/Scheduler confirmation is pending/)).toBeTruthy();
});

it("marks existing, paused/off-day, switched-off, pending and unknown campaigns unavailable", () => {
  mock.rows = [runnerCampaign,
    { ...runnerCampaign, slug: "existing", name: "Already scheduled", cronEnabled: true, hour: null, scheduleMinutes: null },
    { ...runnerCampaign, slug: "off", name: "Off campaign", storeEnabled: false },
    { ...runnerCampaign, slug: "pending", name: "Pending campaign", scheduleStatus: "pending" },
    { ...runnerCampaign, slug: "unknown", name: "Unknown campaign", cronEnabled: undefined },
  ];
  render(<Harness />); click("Add campaign");
  expect((screen.getByRole("radio", { name: /Already scheduled/ }) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("radio", { name: /Off campaign/ }) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("radio", { name: /Pending campaign/ }) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("radio", { name: /Unknown campaign/ }) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("radio", { name: /Alpha/ }) as HTMLInputElement).disabled).toBe(false);
  expect(screen.getByText("Already in runner.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open Off campaign to enable it" }).getAttribute("href")).toBe("/campaigns/off");
  click("Cancel"); expect(mock.save).not.toHaveBeenCalled();
});

it("disables a selected campaign when live data changes or the picker becomes stale", () => {
  const view = render(<Harness />); fill();
  mock.rows = [{ ...runnerCampaign, cronEnabled: true }];
  view.rerender(<Harness />);
  expect((screen.getByRole("button", { name: "Add to runner" }) as HTMLButtonElement).disabled).toBe(true);
  mock.rows = [runnerCampaign]; mock.stale = true;
  view.rerender(<Harness />);
  expect((screen.getByRole("button", { name: "Add to runner" }) as HTMLButtonElement).disabled).toBe(true);
  mock.stale = false; mock.error = "Could not refresh campaigns";
  view.rerender(<Harness />);
  expect((screen.getByRole("button", { name: "Add to runner" }) as HTMLButtonElement).disabled).toBe(true);
  expect(mock.save).not.toHaveBeenCalled();
});

it("retains a definite refusal and form values, allowing a corrected new request", async () => {
  mock.save.mockResolvedValueOnce({ ok: false, uncertain: false, detail: "The schedule changed. Refresh the campaign." });
  render(<Harness />); fill(); click("Add to runner");
  const dialog = screen.getByRole("dialog", { name: "Add campaign to runner" });
  await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("schedule changed"));
  expect((screen.getByLabelText("Time in normal mode") as HTMLInputElement).value).toBe("11:15");
  expect((screen.getByRole("radio", { name: /Alpha/ }) as HTMLInputElement).checked).toBe(true);
  fireEvent.change(screen.getByLabelText("Time in normal mode"), { target: { value: "12:15" } });
  click("Add to runner");
  await waitFor(() => expect(mock.save).toHaveBeenCalledTimes(2));
  expect(mock.save.mock.calls[1][0].operationId).not.toBe(mock.save.mock.calls[0][0].operationId);
  expect(mock.save.mock.calls[1][0].changes[0].time).toBe("12:15");
});

it("retains an in-flight and then uncertain operation after closing, and replays the identical request", async () => {
  let settle!: (result: SaveScheduleEntriesOutcome) => void;
  mock.save.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  render(<Harness />); fill(); click("Add to runner");
  const original = mock.save.mock.calls[0][0];
  expect((screen.getByLabelText("Time in normal mode") as HTMLInputElement).disabled).toBe(true);
  click("Close");
  expect((screen.getByRole("button", { name: "Add campaign" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { settle({ ok: false, uncertain: true, detail: "Reply lost" }); });
  expect(screen.getByTestId("unresolved")).toBeTruthy();
  details(); click("Retry original request");
  await waitFor(() => expect(mock.save).toHaveBeenCalledTimes(2));
  expect(mock.save.mock.calls[1][0]).toBe(original);
  await waitFor(() => expect(screen.queryByTestId("unresolved")).toBeNull());
});

it("closes on a mode change while retaining an uncertain receipt for retry in fixed mode", async () => {
  mock.save.mockResolvedValueOnce({ ok: false, uncertain: true, detail: "Reply lost" });
  const view = render(<Harness />); fill(); click("Add to runner");
  await waitFor(() => expect((screen.getByLabelText("Time in normal mode") as HTMLInputElement).disabled).toBe(true));
  const original = mock.save.mock.calls[0][0];
  view.rerender(<Harness data={{ ...initial, randomDelivery: { ...randomDelivery, enabled: false, effectiveMode: "fixed" } }} />);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add campaign to runner" })).toBeNull());
  expect(screen.getByTestId("unresolved")).toBeTruthy();
  details(); click("Retry original request");
  await waitFor(() => expect(mock.save).toHaveBeenCalledTimes(2));
  expect(mock.save.mock.calls[1][0]).toBe(original);
});

it("keeps an uncertain operation locked after a failed confirmation read until the writer resolves it", async () => {
  mock.save.mockResolvedValueOnce({ ok: false, uncertain: true, detail: "Reply lost" })
    .mockResolvedValueOnce({ ok: false, uncertain: false, detail: "Fresh state unavailable" })
    .mockResolvedValueOnce({ ok: false, uncertain: false, receiptChecked: true, detail: "The schedule changed" });
  render(<Harness />); fill(); click("Add to runner");
  const dialog = screen.getByRole("dialog", { name: "Add campaign to runner" });
  await within(dialog).findByRole("button", { name: "Retry original request" });
  const original = mock.save.mock.calls[0][0];
  fireEvent.click(within(dialog).getByRole("button", { name: "Retry original request" }));
  await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("Fresh state unavailable"));
  expect((screen.getByLabelText("Time in normal mode") as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByTestId("unresolved")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Retry original request" }));
  await waitFor(() => expect(screen.queryByTestId("unresolved")).toBeNull());
  expect((screen.getByLabelText("Time in normal mode") as HTMLInputElement).disabled).toBe(false);
  expect(mock.save.mock.calls.slice(1).map(call => call[0])).toEqual([original, original]);
});

it.each([
  { gate: { allowed: false, reason: "Your role can only view the schedule." } as WriteGate },
  { unavailableReason: "The bot is out of date." },
  { data: { ...initial, date: undefined } },
  { data: { ...initial, timezone: undefined } },
  { data: { ...initial, randomDelivery: { ...randomDelivery, status: "pending" as const } } },
])("disables unavailable additions and leaves no active dialog: %j", props => {
  render(<Harness {...props} />);
  expect((screen.getByRole("button", { name: "Add campaign" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("dialog", { name: "Add campaign to runner" })).toBeNull();
  expect(mock.save).not.toHaveBeenCalled();
});

it("confirms a pending addition even when its recurrence is absent from today's slots", async () => {
  mock.fetch.mockResolvedValue({ campaign: { ...runnerCampaign, cronEnabled: true, scheduleStatus: "ready" } });
  render(<Harness />); fill(); click("Add to runner");
  await waitFor(() => expect(screen.getByText(/Its saved time will be used in normal mode/)).toBeTruthy());
  expect(mock.fetch).toHaveBeenCalledWith("campaign", new URLSearchParams({ slug: "alpha" }), expect.any(AbortSignal));
});
