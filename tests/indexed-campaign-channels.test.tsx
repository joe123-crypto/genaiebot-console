// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IndexedCampaignView } from "@/app/campaigns/_components/indexed-campaign-view";
import { resetLineAvailability } from "@/app/_components/use-line-availability";
import { groupDraftKey } from "@/src/lib/campaign-group-draft";
import { campaign, preview } from "./fixtures/campaign-detail";
import type { CampaignRow, LivePage } from "@/src/lib/live-types";
import type { PreviewRow } from "@/src/lib/types";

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
const initial = (row = mixed) => ({ campaign: row, sync });
const groupRow = (name: string) => screen.getByText(name).closest("tr")!;

beforeEach(() => {
  vi.useFakeTimers(); localStorage.clear(); resetLineAvailability();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); resetLineAvailability(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function serve(readPreview: (url: URL) => Response = () => Response.json(page())) {
  const fetch = vi.fn(async (path: string) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/live/preview") return readPreview(url);
    if (url.pathname === "/api/live/detail") return Response.json({ campaign });
    if (url.pathname === "/api/live/campaign") return Response.json(initial());
    if (url.pathname === "/api/accounts") return Response.json({ observedAt: "now", accounts: [] });
    if (url.pathname === "/api/account-membership") return Response.json({ lines: [] });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it.each([
  { row: mixed, count: 3 },
  { row: { ...mixed, targetCount: 0, telegramCount: 0 }, count: 1 },
  { row: { ...mixed, targetCount: 0, facebookCount: 0 }, count: 1 },
  { row: { ...summary, captionCount: 1 }, count: 1 },
])("includes every channel in the summary and closed assignment count ($count)", async ({ row, count }) => {
  serve();
  await act(async () => { render(<IndexedCampaignView slug={campaign.slug} initial={initial(row)} writable={false} />); });
  expect(screen.getByText(new RegExp(`Runs at .* · ${count} groups? · 1 caption variant`))).toBeTruthy();
  expect(screen.getByText(new RegExp(`Posts to ${count} groups?\\.`))).toBeTruthy();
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
  expect(within(groupRow("Facebook Market")).getByText("Facebook")).toBeTruthy();
  expect(screen.queryByText("Telegram Market")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Load more" })); });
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
