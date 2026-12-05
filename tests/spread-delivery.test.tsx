// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canSpreadDelivery } from "@/src/lib/write-capabilities";
import { blockedRanges, sendSafety } from "@/src/domains/send-safety";
import { clashes, runEndsAt, type DaySlot } from "@/src/domains/schedule";
import type { DeliveryWindow, WriteCapabilities } from "@/src/lib/types";

const mocks = vi.hoisted(() => ({ save: vi.fn(), refresh: vi.fn() }));
vi.mock("@/app/campaigns/actions", () => ({ setCampaignDeliveryModeAction: mocks.save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
import { CampaignDelivery } from "@/app/campaigns/_components/campaign-delivery";

const writes: WriteCapabilities = { enabled: true, affectsProduction: true, fields: { campaigns: ["deliveryMode"] }, delete: [], spreadDelivery: { version: 1, edit: true } };
const window: DeliveryWindow = { mode: "spread", occurrence: "demo:primary:2026-12-05", startAt: "2026-12-05T07:05:00Z", endAt: "2026-12-05T09:05:00Z",
  windowSeconds: 7200, lineWorkload: { default: 25 }, estimatedFinishByLine: { default: "2026-12-05T09:00:00Z" }, pendingCount: 20, deferredCount: 2, uncertainCount: 1, insufficientCapacity: true };
const slot = (overrides: Partial<DaySlot> = {}): DaySlot => ({ slug: "demo", name: "Demo", minutes: 545, time: "09:05", targetCount: 25, accounts: { default: 25 }, ...overrides });

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe("spread delivery gating", () => {
  it("requires live, versioned backend support and the editable field", () => {
    expect(canSpreadDelivery(true, writes).allowed).toBe(true);
    for (const capabilities of [undefined, { ...writes, spreadDelivery: undefined }, { ...writes, fields: {} }, { ...writes, affectsProduction: false }, { ...writes, enabled: false }]) {
      expect(canSpreadDelivery(true, capabilities).allowed).toBe(false);
    }
    expect(canSpreadDelivery(false, writes).allowed).toBe(false);
  });

  it("starts opted out and keeps the selection on a refused save", async () => {
    mocks.save.mockResolvedValue({ ok: false, detail: "Bot unavailable" });
    render(createElement(CampaignDelivery, { slug: "demo", gate: { allowed: true } }));
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "Spread delivery" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save posting pace" })); });
    expect(mocks.save).toHaveBeenCalledWith("demo", "spread");
    expect(screen.getByRole("alert").textContent).toContain("Bot unavailable");
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("saves only on request and refreshes after success", async () => {
    mocks.save.mockResolvedValue({ ok: true });
    render(createElement(CampaignDelivery, { slug: "demo", gate: { allowed: true } }));
    fireEvent.click(screen.getByRole("checkbox"));
    expect(mocks.save).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save posting pace" })); });
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect((screen.getByRole("button", { name: "Save posting pace" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("disables stale writes but retains visible timing and outcome data", () => {
    render(createElement(CampaignDelivery, { slug: "demo", mode: "spread", delivery: window, gate: { allowed: false, reason: "Refresh required" } }));
    expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/20 pending · 2 deferred · 1 uncertain/)).toBeTruthy();
    expect(screen.getByText(/default: estimated finish/)).toBeTruthy();
    expect(screen.getByText(/capacity is insufficient/)).toBeTruthy();
  });
});

describe("spread timeline", () => {
  it("draws the backend window and flags capacity", () => {
    const spread = slot({ deliveryMode: "spread", delivery: window });
    expect(runEndsAt(spread)).toBe(665);
    expect(sendSafety([spread]).some(warning => warning.id === "delivery-capacity:demo:primary")).toBe(true);
  });

  it("allows coordinated windows to overlap while retaining ordinary collision guards", () => {
    const first = slot();
    const second = slot({ slug: "other", minutes: 555 });
    expect(blockedRanges(first, [second]).length).toBeGreaterThan(0);
    expect(clashes([first, second]).length).toBeGreaterThan(0);
    const spread = { ...first, deliveryMode: "spread" as const, delivery: window };
    expect(blockedRanges(spread, [second])).toEqual([]);
    expect(clashes([spread, second])).toEqual([]);
  });
});
