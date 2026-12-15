// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScheduleCounts } from "@/app/schedule/_components/schedule-counts";
import { useHomeChannelStatus } from "@/app/schedule/_components/use-home-channel-status";
vi.mock("@/app/channels/facebook-actions", () => ({ loadFacebookLines: vi.fn(async () => ({ availability: "off", lines: [] })) }));
vi.mock("@/app/channels/telegram-actions", () => ({ loadTelegramLines: vi.fn(async () => ({ availability: "off", lines: [] })) }));
function Counts({ campaignsToday }: { campaignsToday: number }) {
  return <ScheduleCounts campaignsToday={campaignsToday} channels={useHomeChannelStatus()} />;
}
import type { ReactNode } from "react";
import { LiveShell } from "@/app/_components/live-shell";
import { resetLineAvailability } from "@/app/_components/use-line-availability";

/** Deliberately does NOT mock use-live. The sibling suite does, which is why the
 *  Home card once shipped asking the bot for a read it does not serve: the URL and
 *  the refusal behind it were never exercised. These go through the real liveFetch. */

vi.mock("@/app/_components/console-shell", () => ({
  ConsoleShell: ({ children, counts }: { children: ReactNode; counts: { campaigns?: number } }) =>
    <><output aria-label="Sidebar campaigns">{counts.campaigns}</output>{children}</>,
}));

const CLICKS = "/api/live/campaign-clicks?";
const totals = { totalClicks: 120, todayClicks: 3, todayPartial: false };
const lines = [{ id: "default", groupCount: 180 }];
const accounts = [{ id: "default", enabled: true, linked: true, running: true, connected: true }];

/** Every source but the clicks read answers, so only the clicks card can move. */
function serve(clicks: Response) {
  const fetch = vi.fn((path: string, init?: RequestInit) => {
    if (path === "/api/live/batch") {
      const { requests } = JSON.parse(init!.body as string);
      return Promise.resolve(Response.json({ results: requests.map((q: { id: string; view: string }) => ({
        id: q.id, status: q.view === "campaign-clicks" ? clicks.status : 200,
        data: q.view === "campaign-clicks" ? totals : q.view === "navigation" ? { campaignTotal: 11 }
          : q.view === "lines" ? { lines } : q.view === "accounts" ? { observedAt: "now", accounts } : {},
      })) }));
    }
    if (path.startsWith("/api/live/campaign-clicks")) return Promise.resolve(clicks.clone());
    if (path.startsWith("/api/live/navigation")) return Promise.resolve(Response.json({ campaignTotal: 11 }));
    if (path === "/api/account-membership") return Promise.resolve(Response.json({ lines }));
    return Promise.resolve(Response.json({ observedAt: "now", accounts }));
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); resetLineAvailability(); });

describe("the Home click totals against the live route", () => {
  it("shares navigation polling and refreshes click totals every three minutes or on return", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const fetch = serve(Response.json(totals));
    const calls = (prefix: string) => fetch.mock.calls.flatMap(([url, init]) => url === "/api/live/batch"
      ? JSON.parse(init!.body as string).requests.map((q: { view: string; query: string }) => `/api/live/${q.view}?${q.query}`)
      : [url]).filter((url: string) => url.startsWith(prefix)).length;
    const navigationCalls = () => calls("/api/live/navigation");
    const clickCalls = () => calls(CLICKS);
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    try {
      render(<LiveShell operator={{ name: "Joe", meta: "" }}><Counts campaignsToday={10} /></LiveShell>);
      await advance(10);
      expect(screen.getByLabelText("Sidebar campaigns").textContent).toBe("11");
      expect(screen.getByText("Campaigns").parentElement?.querySelector(".stat-value")?.textContent).toBe("11");
      expect(navigationCalls()).toBe(1);
      expect(clickCalls()).toBe(1);

      await advance(30_000);
      expect(navigationCalls()).toBe(2);
      expect(clickCalls()).toBe(1);
      await advance(150_000);
      expect(navigationCalls()).toBe(7);
      expect(clickCalls()).toBe(2);

      await act(async () => { window.dispatchEvent(new Event("genaie:changed")); });
      await advance(10);
      expect(navigationCalls()).toBe(8);
      visibility.mockReturnValue("hidden");
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      const before = clickCalls();
      await advance(180_000);
      expect(clickCalls()).toBe(before);
      visibility.mockReturnValue("visible");
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      await advance(10);
      expect(clickCalls()).toBe(before + 1);
    } finally {
      visibility.mockRestore();
      online.mockRestore();
    }
  });

  it("asks for totals with no slug, and shows them", async () => {
    const fetch = serve(Response.json(totals));
    render(<Counts campaignsToday={10} />);

    await waitFor(() => expect(screen.getByText("120")).toBeTruthy());
    expect(screen.getByText("All time")).toBeTruthy();
    expect(screen.getByText("3 today")).toBeTruthy();
    // A slug here would make this the per-campaign report, which has no daily count.
    expect(fetch).toHaveBeenCalledWith(CLICKS, expect.objectContaining({ cache: "no-store" }));
  });

  it("names the missing bot update when the bot refuses the slugless read", async () => {
    serve(Response.json({ error: "Campaign click counts require one valid slug." }, { status: 400 }));
    render(<Counts campaignsToday={10} />);

    await waitFor(() => expect(screen.getByText("All time · needs the bot update")).toBeTruthy());
    expect(screen.getByText("Deploy the companion bot update for click totals.")).toBeTruthy();
    expect(screen.queryByText("All time · unavailable")).toBeNull();
  });

  it("calls a synchronizing bot unavailable rather than out of date", async () => {
    serve(Response.json({ error: "Campaign click counts are unavailable." }, { status: 503 }));
    render(<Counts campaignsToday={10} />);

    await waitFor(() => expect(screen.getByText("All time · unavailable")).toBeTruthy());
    expect(screen.getByText("— today")).toBeTruthy();
    expect(screen.queryByText("Deploy the companion bot update for click totals.")).toBeNull();
  });
});
