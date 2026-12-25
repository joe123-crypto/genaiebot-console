// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScheduleCounts } from "@/app/schedule/_components/schedule-counts";
import { homeChannelSummaries, currentMetrics, EMPTY_CHANNEL } from "@/src/domains/home-channel-status";
import { lineAvailabilities, NO_LINE_AVAILABILITY } from "@/src/domains/line-availability";
import { disabledChannel, homeStatus, facebookLine, telegramLine, whatsappAccount } from "./fixtures/home-channel-status";

vi.mock("@/app/_components/use-live", () => ({ LiveError: Error, liveFetch: vi.fn(async () => ({ totalClicks: 0, todayClicks: 0 })), useLivePoll: vi.fn() }));
vi.mock("@/app/_components/live-shell", () => ({ useNavigationCounts: () => ({ campaigns: 22 }) }));
afterEach(cleanup);

const mainValue = (label: string) => screen.getByText(label).parentElement!.querySelector(".stat-value")!.textContent;

describe("Home's multi-channel summary", () => {
  it("keeps all statistics but omits the timeline note in random mode", () => {
    render(<ScheduleCounts campaignsToday={8} channels={homeStatus()} mode="random" />);
    expect(mainValue("Campaigns")).toBe("22");
    expect(mainValue("Groups / chats")).toBe("140");
    expect(mainValue("Accounts connected")).toBe("3 of 5");
    expect(screen.getByText("Link clicks")).toBeTruthy();
    expect(screen.queryByText(/on today's timeline/)).toBeNull();
  });
  it("adds known memberships and reports each platform's connections", () => {
    render(<ScheduleCounts campaignsToday={8} channels={homeStatus()} />);
    expect(mainValue("Groups / chats")).toBe("140");
    expect(mainValue("Accounts connected")).toBe("3 of 5");
    const groups = within(screen.getByLabelText("Groups and chats by channel"));
    expect(groups.getByText("113")).toBeTruthy();
    expect(groups.getByText("12")).toBeTruthy();
    expect(groups.getByText("15")).toBeTruthy();
    const accounts = within(screen.getByLabelText("Connections by channel"));
    expect(accounts.getAllByText("1 of 2")).toHaveLength(2);
    expect(accounts.getByText("1 of 1")).toBeTruthy();
    expect(mainValue("Campaigns")).toBe("22");
    expect(screen.getByText("8 on today's timeline")).toBeTruthy();
    expect(screen.queryByText(/Partial/)).toBeNull();
  });

  it("keeps per-channel detail hidden until requested, with a compact note in the cards", () => {
    render(<ScheduleCounts campaignsToday={8} channels={homeStatus()} />);
    const summary = document.querySelector(".schedule-counts")!;
    expect(summary.querySelector(".channel-count-breakdown")).toBeNull();
    expect(within(summary as HTMLElement).getAllByText("3 channels")).toHaveLength(2);
    expect(screen.queryByRole("dialog", { name: "About Group and chat counts" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More about Group and chat counts" }));
    const details = screen.getByRole("dialog", { name: "About Group and chat counts" });
    expect(within(details).getByText("Facebook")).toBeTruthy();
    expect(within(details).getByText("12")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "About Group and chat counts" })).toBeNull();
  });

  it.each(["whatsapp", "facebook", "telegram"] as const)("supports a %s-only workspace", channel => {
    const status = homeStatus();
    if (channel !== "whatsapp") status.whatsapp = { accountsHealth: "live", summariesHealth: "live", summaries: [], map: lineAvailabilities({ accounts: [] }) };
    if (channel !== "facebook") status.facebook = disabledChannel;
    if (channel !== "telegram") status.telegram = { ...disabledChannel, availability: "unsupported" };
    render(<ScheduleCounts campaignsToday={0} channels={status} />);
    expect(mainValue("Groups / chats")).toBe(channel === "whatsapp" ? "113" : channel === "facebook" ? "12" : "15");
    expect(mainValue("Accounts connected")).toBe(channel === "facebook" ? "1 of 1" : "1 of 2");
    expect(screen.queryByText(/Partial/)).toBeNull();
    if (channel !== "facebook") expect(screen.getAllByText("Not enabled")).toHaveLength(2);
    if (channel !== "telegram") expect(screen.getAllByText("Bot update required")).toHaveLength(2);
  });

  it("shows true zeros when accounts are empty and excludes the phantom default", () => {
    const status = homeStatus();
    status.whatsapp.summaries = [];
    status.whatsapp.map = lineAvailabilities({ accounts: [whatsappAccount("default", { configured: false, linked: false, enabled: false, running: false, connected: false, number: null, pairingSessionId: null })] }, []);
    status.facebook.lines = [];
    status.telegram.lines = [];
    render(<ScheduleCounts campaignsToday={0} channels={status} />);
    expect(mainValue("Groups / chats")).toBe("0");
    expect(mainValue("Accounts connected")).toBe("0 of 0");
    expect(screen.getByText("No accounts yet")).toBeTruthy();
  });

  it("keeps account membership counts even when sign-in is lost, without claiming a connection", () => {
    const status = homeStatus();
    status.facebook.lines = [facebookLine({ hasSession: false, signedIn: true }), facebookLine({ line: "fb-other", signedIn: false })];
    status.telegram.lines = [telegramLine({ hasSession: false })];
    status.whatsapp.map = lineAvailabilities({ accounts: [
      whatsappAccount("default", { enabled: false }),
      whatsappAccount("ads", { recovery: { state: "auth_required", reasonCode: null, attemptCount: 0,
        nextRetryAt: null, lastConnectedAt: null, lastTransportAt: null, operatorAction: "link" } }),
    ] }, status.whatsapp.summaries);
    const summaries = homeChannelSummaries(status);
    expect(currentMetrics(summaries, "connections").values).toEqual([
      { connected: 0, total: 2 }, { connected: 0, total: 2 }, { connected: 0, total: 1 },
    ]);
    // Each account reports 12 memberships; shared destinations intentionally still count twice.
    expect(summaries[1].groups.value).toBe(24);
  });

  it("does not count a side-channel line a second time if it appears in WhatsApp summaries", () => {
    const status = homeStatus();
    status.whatsapp.summaries!.push({ id: "fb-shop", groupCount: 12 }, { id: "tg-shop", groupCount: 8 });
    expect(homeChannelSummaries(status)[0].groups.value).toBe(113);
    expect(homeChannelSummaries(status)[0].connections.value).toEqual({ connected: 1, total: 2 });
  });

  it("labels retained values and excludes them from current combined totals", () => {
    const status = homeStatus();
    status.facebook.health = "stale";
    status.whatsapp.accountsHealth = "stale";
    render(<ScheduleCounts campaignsToday={0} channels={status} />);
    expect(mainValue("Groups / chats")).toBe("128");
    expect(mainValue("Accounts connected")).toBe("1 of 2");
    expect(screen.getByText("12 · Last available")).toBeTruthy();
    expect(screen.getByText("1 of 1 · Last available")).toBeTruthy();
    expect(screen.getByText("1 of 2 · Last available")).toBeTruthy();
    expect(screen.getByText("Partial counts")).toBeTruthy();
    expect(screen.getByText("Partial status")).toBeTruthy();
  });

  it("uses a dash instead of a false zero while no source is known", () => {
    const status = homeStatus();
    status.whatsapp = { map: NO_LINE_AVAILABILITY, summaries: null, accountsHealth: "error", summariesHealth: "error" };
    status.facebook = { ...EMPTY_CHANNEL, health: "error" };
    status.telegram = { ...EMPTY_CHANNEL, health: "error" };
    render(<ScheduleCounts campaignsToday={0} channels={status} />);
    expect(mainValue("Groups / chats")).toBe("—");
    expect(mainValue("Accounts connected")).toBe("—");
    expect(screen.getAllByText("Unavailable")).toHaveLength(6);
  });

  it("does not infer offline status from an unknown or unreported WhatsApp connection", () => {
    const status = homeStatus();
    status.whatsapp.map = lineAvailabilities({ accounts: [whatsappAccount("default", { connected: null })] }, status.whatsapp.summaries);
    const summaries = homeChannelSummaries(status);
    expect(summaries[0].connections.value).toBeNull();
    expect(currentMetrics(summaries, "connections").partial).toBe(true);
    expect(summaries[0].groups.value).toBe(113);
  });
});
