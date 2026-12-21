// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IndexedCampaignView } from "@/app/campaigns/_components/indexed-campaign-view";
import { resetLineAvailability } from "@/app/_components/use-line-availability";
import { groupDraftKey } from "@/src/lib/campaign-group-draft";
import { campaign, preview } from "./fixtures/campaign-detail";
import type { CampaignRow, LivePage } from "@/src/lib/live-types";
import type { PreviewRow, RosterStatus } from "@/src/lib/types";

vi.mock("@/app/campaigns/actions", () => ({ applyCampaignGroupsAction: vi.fn() }));
vi.mock("@/app/campaigns/_components/campaign-clicks", () => ({ CampaignClicks: () => null }));
vi.mock("@/app/campaigns/_components/campaign-delivery", () => ({ CampaignDelivery: () => null }));
vi.mock("@/app/campaigns/_components/campaign-images", () => ({ CampaignImages: () => null }));
vi.mock("@/app/campaigns/_components/caption-variants", () => ({ CaptionVariants: () => null }));
vi.mock("@/app/campaigns/_components/campaign-switch", () => ({ CampaignStatus: () => null, CampaignSwitch: () => null, NoCronNotice: () => null }));

const { captions, images, assets, script, ...summary } = campaign;
const mixed: CampaignRow = { ...summary, captionCount: 1, targetCount: 1, facebookCount: 1, telegramCount: 1 };
const sync = { revision: "1", state: "live" as const, stale: false, syncedAt: "2026-12-13T10:00:00Z" };
const rows: PreviewRow[] = [preview.groups[0],
  { ...preview.groups[0], jid: "market@facebook", name: "Facebook Market", account: "fb-shop", cap: null },
  { ...preview.groups[0], jid: "-100123@telegram", name: "Telegram Market", account: "tg-shop", cap: null }];
const page = (overrides: Partial<LivePage<PreviewRow>> = {}): LivePage<PreviewRow> => ({ rows: rows.slice(0, 2), revision: "1", sync, total: 3, nextCursor: "page-2", ...overrides });
const initial = (row = mixed, roster?: RosterStatus) => ({ campaign: row, sync, roster });
const groupRow = (name: string) => screen.getByText(name).closest("tr")!;

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-13T10:00:00Z")); localStorage.clear(); resetLineAvailability();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); resetLineAvailability(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function serve(readPreview: (url: URL) => Response = () => Response.json(page()), readSummary = () => initial()) {
  const fetch = vi.fn(async (path: string) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/live/preview") return readPreview(url);
    if (url.pathname === "/api/live/detail") return Response.json({ campaign });
    if (url.pathname === "/api/live/campaign") return Response.json(readSummary());
    if (url.pathname === "/api/accounts") return Response.json({ observedAt: "now", accounts: [] });
    if (url.pathname === "/api/account-membership") return Response.json({ lines: [] });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it.each([
  { row: mixed, count: 3, breakdown: "WhatsApp 1 · Facebook 1 · Telegram 1" },
  { row: { ...mixed, facebookCount: 0, telegramCount: 0 }, count: 1, breakdown: "WhatsApp 1 · Facebook 0 · Telegram 0" },
  { row: { ...mixed, targetCount: 0, telegramCount: 0 }, count: 1, breakdown: "WhatsApp 0 · Facebook 1 · Telegram 0" },
  { row: { ...mixed, targetCount: 0, facebookCount: 0 }, count: 1, breakdown: "WhatsApp 0 · Facebook 0 · Telegram 1" },
  { row: { ...mixed, targetCount: 0, facebookCount: 0, telegramCount: 0 }, count: 0, breakdown: "WhatsApp 0 · Facebook 0 · Telegram 0" },
  { row: { ...summary, captionCount: 1 }, count: 1, breakdown: "WhatsApp 1 · Facebook 0 · Telegram 0" },
])("includes every channel in the summary and closed assignment count ($breakdown)", async ({ row, count, breakdown }) => {
  serve();
  await act(async () => { render(<IndexedCampaignView slug={campaign.slug} initial={initial(row)} writable={false} />); });
  expect(screen.getByText(new RegExp(`Runs at .* · ${count} destinations? · 1 caption variant`))).toBeTruthy();
  expect(screen.getByText(breakdown)).toBeTruthy();
  expect(screen.getByText(new RegExp(`Posts to ${count} destinations?\\.`))).toBeTruthy();
});

it("refreshes channel counts from summary polls and hides them when discovery expires", async () => {
  const start = Date.now();
  const roster: RosterStatus = { version: 1, revision: "membership-1", observedAt: new Date(start).toISOString(),
    validUntil: new Date(start + 90_000).toISOString(), lines: { default: "posting" } };
  let fail = false;
  serve(undefined, () => {
    if (fail) throw new Error("Updates unavailable.");
    return initial({ ...mixed, targetCount: 4, facebookCount: 2, telegramCount: 3 }, roster);
  });
  await act(async () => { render(<IndexedCampaignView slug={campaign.slug} initial={initial(mixed, roster)} writable={false} />); });
  expect(screen.getByText("WhatsApp 1 · Facebook 1 · Telegram 1")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByText(/Runs at .* · 9 destinations ·/)).toBeTruthy();
  expect(screen.getByText("WhatsApp 4 · Facebook 2 · Telegram 3")).toBeTruthy();
  expect(screen.getByText(/Posts to 9 destinations\./)).toBeTruthy();
  fail = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByText("WhatsApp 4 · Facebook 2 · Telegram 3")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(30_002); });
  expect(screen.getByText(/Destination count unavailable/)).toBeTruthy();
  expect(screen.queryByText("WhatsApp 4 · Facebook 2 · Telegram 3")).toBeNull();
  expect(screen.queryByText(/9 destinations/)).toBeNull();
});

it("pages mixed-channel rows, retains a draft on failed refresh, and updates channel status", async () => {
  let fail = false;
  let refreshed = false;
  const fetch = serve(url => {
    if (fail) return Response.json({ error: "Preview unavailable." }, { status: 503 });
    if (url.searchParams.has("cursor")) return Response.json(page({ rows: [rows[2]], nextCursor: null }));
    if (refreshed) return Response.json(page({ revision: "2", rows: rows.map(row => ({ ...row, sendsToday: false })), nextCursor: null }));
    if (url.searchParams.has("since")) return Response.json({ revision: "1", unchanged: true, sync });
    return Response.json(page());
  });
  await act(async () => { render(<IndexedCampaignView slug={campaign.slug} initial={initial()} writable={false} />); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Show groups" })); });
  expect(screen.getByText(/Runs at .* · 3 destinations ·/)).toBeTruthy();
  expect(within(groupRow("Facebook Market")).getByText("Facebook")).toBeTruthy();
  expect(screen.queryByText("Telegram Market")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Load more" })); });
  expect(screen.getByText(/Runs at .* · 3 destinations ·/)).toBeTruthy();
  expect(screen.getByText("WhatsApp 1 · Facebook 1 · Telegram 1")).toBeTruthy();
  expect(within(groupRow("Telegram Market")).getByText("Telegram")).toBeTruthy();
  expect(screen.getAllByRole("row")).toHaveLength(4);
  fireEvent.click(screen.getByRole("button", { name: "Pause Facebook Market in this campaign" }));
  const stored = localStorage.getItem(groupDraftKey(campaign.slug));
  expect(JSON.parse(stored!).paused).toEqual(["market@facebook"]);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByText("Telegram Market")).toBeTruthy();
  fail = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByText(/Preview unavailable/)).toBeTruthy();
  expect(localStorage.getItem(groupDraftKey(campaign.slug))).toBe(stored);
  expect(screen.getByText("Telegram Market")).toBeTruthy();
  fail = false; refreshed = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(within(groupRow("Facebook Market")).getByText("Paused · draft")).toBeTruthy();
  expect(within(groupRow("Telegram Market")).getByText("Not posting today")).toBeTruthy();
  expect(screen.getAllByRole("row")).toHaveLength(4);
  expect(localStorage.getItem(groupDraftKey(campaign.slug))).toBe(stored);
  expect(fetch.mock.calls.some(([url]) => url.includes("cursor=page-2"))).toBe(true);
}, 20_000);
