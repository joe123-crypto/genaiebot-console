// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS } from "@/src/domains/subscription.mjs";
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), pathname: "/campaigns" }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => router.pathname }));
import { SubscriptionExpiry } from "@/app/_components/subscription-expiry";
const NOW = Date.parse("2026-12-21T13:00:00.000Z");
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); vi.clearAllMocks(); router.pathname = "/campaigns"; });
afterEach(() => { cleanup(); vi.useRealTimers(); });
describe("already-open console subscription deadline", () => {
  it("navigates to subscription at expiry", () => {
    render(<SubscriptionExpiry endsAt={new Date(NOW + 1000).toISOString()} />);
    act(() => vi.advanceTimersByTime(1000));
    expect(router.replace).toHaveBeenCalledWith("/subscription");
  });
  it("preserves access to account settings instead of redirecting", () => {
    router.pathname = "/account";
    render(<SubscriptionExpiry endsAt={new Date(NOW + 1000).toISOString()} />);
    act(() => vi.advanceTimersByTime(1000));
    expect(router.refresh).toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });
  it("rearms long subscriptions beyond the browser's maximum timer duration", () => {
    render(<SubscriptionExpiry endsAt={new Date(NOW + 40 * DAY_MS).toISOString()} />);
    act(() => vi.advanceTimersByTime(25 * DAY_MS));
    expect(router.replace).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(15 * DAY_MS));
    expect(router.replace).toHaveBeenCalledWith("/subscription");
  });
});
