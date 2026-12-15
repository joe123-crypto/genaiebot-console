// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScheduleCounts } from "@/app/schedule/_components/schedule-counts";
import { useHomeChannelStatus } from "@/app/schedule/_components/use-home-channel-status";
vi.mock("@/app/channels/facebook-actions", () => ({ loadFacebookLines: vi.fn(async () => ({ availability: "off", lines: [] })) }));
vi.mock("@/app/channels/telegram-actions", () => ({ loadTelegramLines: vi.fn(async () => ({ availability: "off", lines: [] })) }));
function Counts({ campaignsToday }: { campaignsToday: number }) {
  return <ScheduleCounts campaignsToday={campaignsToday} channels={useHomeChannelStatus()} />;
}
import { resetLineAvailability } from "@/app/_components/use-line-availability";

const mock = vi.hoisted(() => ({ live: vi.fn(), poll: vi.fn(), navigation: vi.fn() }));
/** Partial: the card tells a refused read from a failed one by the real LiveError. */
vi.mock("@/app/_components/use-live", async importOriginal => ({
  ...await importOriginal<typeof import("@/app/_components/use-live")>(),
  liveFetch: mock.live, useLivePoll: mock.poll,
}));

vi.mock("@/app/_components/live-shell", () => ({ useNavigationCounts: mock.navigation }));

const lines = [{ id: "default", groupCount: 180 }, { id: "ads", groupCount: 132 }];
const line = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, enabled: true, linked: true, running: true, connected: true, ...extra });
const accounts = [line("default"), line("ads"), line("spare", { connected: false })];
const reply = (value: unknown, ok = true) => Promise.resolve({ ok, json: async () => value } as Response);

function serve({ membership = true, gateway = true } = {}) {
  vi.stubGlobal("fetch", vi.fn((path: string) =>
    path === "/api/account-membership" ? reply({ lines }, membership) : reply({ observedAt: "now", accounts }, gateway)));
}
const value = (label: string) => screen.getByText(label).parentElement?.querySelector(".stat-value")?.textContent;

beforeEach(() => {
  mock.navigation.mockReturnValue({ campaigns: 11 });
  mock.live.mockResolvedValue({ totalClicks: 120, todayClicks: 3, todayPartial: false });
  // The gateway read is shared between every screen that shows groups, so it
  // lives in a module store. A case that wants a cold console has to say so.
  resetLineAvailability();
  serve();
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); resetLineAvailability(); });

describe("the counts beside the overlap card", () => {
  it("totals groups across lines, counts campaigns and connected lines", async () => {
    render(<Counts campaignsToday={10} />);
    await waitFor(() => expect(value("Groups / chats")).toBe("312"));
    expect(screen.getByLabelText("Groups and chats by channel").textContent).toContain("WhatsApp312");
    expect(value("Campaigns")).toBe("11");
    expect(screen.getByText("10 on today's timeline")).toBeDefined();
    expect(value("Accounts connected")).toBe("2 of 3");
    expect(value("Link clicks")).toBe("120");
    expect(screen.getByText("All time")).toBeDefined();
    expect(screen.getByText("3 today")).toBeDefined();
  });

  it("counts no lines for a workspace that has made none", async () => {
    // The gateway invents a `default` account for a bot with none configured.
    // Counting it would report a line that is not there, and the old "total 0
    // means the read failed" rule would then call a true zero unavailable.
    vi.stubGlobal("fetch", vi.fn((path: string) => path === "/api/account-membership"
      ? reply({ lines: [] })
      : reply({ observedAt: "now", accounts: [line("default", { enabled: false, running: false, connected: false, configured: false, linked: false, number: null, pairingSessionId: null })] })));
    render(<Counts campaignsToday={0} />);
    await waitFor(() => expect(value("Accounts connected")).toBe("0 of 0"));
    expect(screen.getByText("No accounts yet")).toBeDefined();
  });

  it("shows every source it did reach when one fails", async () => {
    mock.live.mockRejectedValue(new Error("Live updates unavailable."));
    mock.navigation.mockReturnValue({});
    serve({ gateway: false });
    render(<Counts campaignsToday={10} />);
    await waitFor(() => expect(value("Groups / chats")).toBe("312"));
    expect(value("Campaigns")).toBe("—");
    expect(value("Accounts connected")).toBe("—");
    expect(screen.getByText("Partial status")).toBeDefined();
    expect(value("Link clicks")).toBe("—");
    expect(screen.getByText("All time · unavailable")).toBeDefined();
  });

  it("holds a dash rather than a zero while nothing has been read", () => {
    mock.live.mockReturnValue(new Promise(() => {}));
    serve({ membership: false, gateway: false });
    render(<Counts campaignsToday={10} />);
    expect(value("Groups / chats")).toBe("—");
    expect(value("Accounts connected")).toBe("—");
  });

  /** "I have no way of knowing that a group is available" -- answered with an
   *  exact total on the screen that gets opened first. */
  it("keeps membership totals separate from paused and disconnected account status", async () => {
    vi.stubGlobal("fetch", vi.fn((path: string) => path === "/api/account-membership"
      ? reply({ lines })
      : reply({ observedAt: "now", accounts: [
        line("default"),
        line("ads", { enabled: false, running: false, connected: false }),
        line("spare", { connected: false, running: false }),
      ] })));
    render(<Counts campaignsToday={10} />);

    await waitFor(() => expect(value("Accounts connected")).toBe("1 of 3"));
    expect(screen.getByLabelText("Connections by channel").textContent).toContain("WhatsApp1 of 3");
    // Memberships come from the lines view even when an account stops posting.
    expect(screen.getByLabelText("Groups and chats by channel").textContent).toContain("WhatsApp312");
    // The card naming each line is in Home's warning stack (live-schedule.test.tsx).
    expect(screen.queryByText(/ads is paused\./)).toBeNull();
  });

  it("says nothing about stopped lines while every line is posting", async () => {
    render(<Counts campaignsToday={10} />);
    await waitFor(() => expect(value("Accounts connected")).toBe("2 of 3"));
    // `spare` is connecting and must not increase the connected count.
    expect(screen.getByLabelText("Connections by channel").textContent).toContain("WhatsApp2 of 3");
    expect(screen.queryByText(/on lines that are not posting/)).toBeNull();
  });

  it("refreshes zero counts, labels the partial day, and retains the last successful result", async () => {
    let clicks: { totalClicks: number; todayClicks: number; todayPartial: boolean } | null = {
      totalClicks: 0, todayClicks: 0, todayPartial: true,
    };
    mock.live.mockImplementation(() => {
      return clicks ? Promise.resolve(clicks) : Promise.reject(new Error("Unavailable"));
    });
    render(<Counts campaignsToday={10} />);
    await waitFor(() => expect(value("Link clicks")).toBe("0"));
    expect(screen.getByText("0 today (since update)")).toBeDefined();

    const refresh = () => act(async () => { await mock.poll.mock.lastCall?.[0](new AbortController().signal); });
    clicks = { totalClicks: 5, todayClicks: 2, todayPartial: false };
    await refresh();
    expect(value("Link clicks")).toBe("5");
    expect(screen.getByText("2 today")).toBeDefined();

    clicks = null;
    await refresh();
    expect(value("Link clicks")).toBe("5");
    expect(screen.getByText("Last daily count · 2")).toBeDefined();
    expect(screen.getByText("All time · last available")).toBeDefined();
  });
});
