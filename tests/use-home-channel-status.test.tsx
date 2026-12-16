// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHANNEL_STATUS_INTERVAL, useHomeChannelStatus } from "@/app/schedule/_components/use-home-channel-status";
import { ScheduleCounts } from "@/app/schedule/_components/schedule-counts";
import { homeStatus, facebookLine, telegramLine } from "./fixtures/home-channel-status";
import type { HomeChannelStatus } from "@/src/domains/home-channel-status";
import type { FacebookLinesView } from "@/src/lib/facebook-types";

const readers = vi.hoisted(() => ({ facebook: vi.fn(), telegram: vi.fn() }));
vi.mock("@/app/channels/facebook-actions", () => ({ loadFacebookLines: readers.facebook }));
vi.mock("@/app/channels/telegram-actions", () => ({ loadTelegramLines: readers.telegram }));
vi.mock("@/app/_components/use-line-availability", () => ({ useLineAvailability: () => homeStatus().whatsapp }));
vi.mock("@/app/_components/live-shell", () => ({ useNavigationCounts: () => ({ campaigns: 22 }) }));

let seen: HomeChannelStatus;
function Consumer() {
  seen = useHomeChannelStatus();
  return <ScheduleCounts campaignsToday={0} channels={seen} />;
}
const flush = () => act(async () => { await Promise.resolve(); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const event = (target: Window | Document, name: string) => act(async () => { target.dispatchEvent(new Event(name)); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ totalClicks: 0, todayClicks: 0, todayPartial: false })));
  readers.facebook.mockResolvedValue({ availability: "on", lines: [facebookLine()] });
  readers.telegram.mockResolvedValue({ availability: "on", lines: [telegramLine()] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("reads each platform once for the summary and refreshes on heartbeat, changes and return", async () => {
  const visibility = vi.mocked(Object.getOwnPropertyDescriptor(document, "visibilityState")!.get!);
  const online = vi.mocked(Object.getOwnPropertyDescriptor(navigator, "onLine")!.get!);
  render(<Consumer />);
  await flush();
  expect(readers.facebook).toHaveBeenCalledExactlyOnceWith();
  expect(readers.telegram).toHaveBeenCalledExactlyOnceWith();
  expect(screen.getByText("133")).toBeTruthy();
  // Not on the 30 s live heartbeat: each read costs the bot Firestore reads.
  await advance(30_000);
  expect(readers.facebook).toHaveBeenCalledTimes(1);
  await advance(CHANNEL_STATUS_INTERVAL);
  expect(readers.facebook).toHaveBeenCalledTimes(2);
  await event(window, "genaie:changed");
  expect(readers.facebook).toHaveBeenCalledTimes(3);
  visibility.mockReturnValue("hidden");
  await event(document, "visibilitychange");
  await event(window, "genaie:changed");
  await advance(2 * CHANNEL_STATUS_INTERVAL);
  expect(readers.facebook).toHaveBeenCalledTimes(3);
  visibility.mockReturnValue("visible");
  await event(document, "visibilitychange");
  expect(readers.facebook).toHaveBeenCalledTimes(4);
  online.mockReturnValue(false);
  await event(window, "offline");
  await event(window, "genaie:changed");
  await advance(2 * CHANNEL_STATUS_INTERVAL);
  expect(readers.facebook).toHaveBeenCalledTimes(4);
  online.mockReturnValue(true);
  await event(window, "online");
  expect(readers.facebook).toHaveBeenCalledTimes(5);
  expect(readers.telegram).toHaveBeenCalledTimes(5);
});

it("starts reading on return when mounted hidden/offline", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  render(<Consumer />);
  await advance(30_000);
  expect(readers.facebook).not.toHaveBeenCalled();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  await event(window, "online");
  expect(readers.facebook).toHaveBeenCalledTimes(1);
});

it("retains failed channel values, updates healthy channels independently, and recovers", async () => {
  render(<Consumer />);
  await flush();
  readers.facebook.mockResolvedValue({ availability: "error", lines: [], detail: "Unavailable" });
  readers.telegram.mockResolvedValue({ availability: "on", lines: [telegramLine({ groupCount: 20 })] });
  await advance(CHANNEL_STATUS_INTERVAL);
  expect(seen.facebook.health).toBe("stale");
  expect(seen.facebook.lines[0].groupCount).toBe(12);
  expect(seen.telegram.lines[0].groupCount).toBe(20);
  expect(screen.getByText("12 · Last available")).toBeTruthy();
  // Facebook is retained in the breakdown but excluded from this current total.
  expect(screen.getByText("133")).toBeTruthy();
  readers.facebook.mockResolvedValue({ availability: "on", lines: [facebookLine({ groupCount: 30 })] });
  await event(window, "genaie:changed");
  expect(seen.facebook.health).toBe("live");
  expect(document.querySelector(".schedule-counts")!.textContent).not.toContain("Last available");
  expect(screen.getByText("163")).toBeTruthy();
});

it("keeps stale indexed channel values out of current totals", async () => {
  readers.facebook.mockResolvedValue({ availability: "on", lines: [facebookLine()],
    sync: { stale: true, state: "stale", revision: "1", syncedAt: "2026-12-15T00:00:00Z" } });
  render(<Consumer />);
  await flush();
  expect(seen.facebook.health).toBe("stale");
  expect(screen.getByText("12 · Last available")).toBeTruthy();
  expect(screen.getByText("121")).toBeTruthy();
  // The five-minute cadence from main remains unchanged.
  await advance(60_000);
  expect(readers.facebook).toHaveBeenCalledTimes(1);
});

it("allows Telegram to load while Facebook is pending and handles first-read failures", async () => {
  let finish!: (value: FacebookLinesView) => void;
  readers.facebook.mockReturnValue(new Promise<FacebookLinesView>(resolve => { finish = resolve; }));
  render(<Consumer />);
  await flush();
  expect(seen.facebook.health).toBe("loading");
  expect(seen.telegram.health).toBe("live");
  expect(screen.getByText("121")).toBeTruthy();
  await act(async () => { finish({ availability: "error", lines: [], detail: "Unavailable" }); });
  expect(seen.facebook.health).toBe("error");
  expect(screen.getAllByText("Unavailable")).toHaveLength(2);
});

it("does not trust an old disabled state after a failed refresh", async () => {
  readers.facebook.mockResolvedValue({ availability: "off", lines: [] });
  render(<Consumer />);
  await flush();
  expect(screen.getAllByText("Not enabled")).toHaveLength(2);
  readers.facebook.mockRejectedValue(new Error("Network error"));
  await event(window, "genaie:changed");
  expect(screen.queryByText("Not enabled")).toBeNull();
  expect(screen.getAllByText("Unavailable")).toHaveLength(2);
});

it("serializes pending reads and discards cancelled results in Strict Mode", async () => {
  let finish!: (value: FacebookLinesView) => void;
  readers.facebook.mockReturnValueOnce(new Promise<FacebookLinesView>(resolve => { finish = resolve; }));
  render(<StrictMode><Consumer /></StrictMode>);
  await flush();
  expect(readers.facebook).toHaveBeenCalledTimes(1);
  readers.facebook.mockResolvedValue({ availability: "on", lines: [facebookLine({ groupCount: 20 })] });
  await act(async () => { finish({ availability: "on", lines: [facebookLine({ groupCount: 999 })] }); });
  expect(readers.facebook).toHaveBeenCalledTimes(2);
  expect(seen.facebook.lines[0].groupCount).toBe(20);
  expect(screen.queryByText("999")).toBeNull();
});

it("stops polling on unmount and ignores a late response", async () => {
  let finish!: (value: FacebookLinesView) => void;
  readers.facebook.mockReturnValue(new Promise<FacebookLinesView>(resolve => { finish = resolve; }));
  const view = render(<Consumer />);
  await flush();
  view.unmount();
  await act(async () => { finish({ availability: "on", lines: [facebookLine()] }); });
  await advance(2 * CHANNEL_STATUS_INTERVAL);
  expect(readers.facebook).toHaveBeenCalledTimes(1);
  expect(seen.facebook.health).toBe("loading");
});
