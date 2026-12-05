import { TEST_ACTOR } from "./auth-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ writable: true, capabilities: vi.fn(), update: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/src/config", async original => ({ ...await original<typeof import("@/src/config")>(), get WRITES_ENABLED() { return mocks.writable; } }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/src/lib/bot-client", async original => ({ ...await original<typeof import("@/src/lib/bot-client")>(), getCapabilities: mocks.capabilities, updateCampaign: mocks.update }));
import { setCampaignDeliveryModeAction } from "@/app/campaigns/actions";

beforeEach(() => {
  vi.clearAllMocks(); mocks.writable = true;
  mocks.capabilities.mockResolvedValue({ enabled: true, affectsProduction: true, fields: { campaigns: ["deliveryMode"] }, delete: [], spreadDelivery: { version: 1, edit: true } });
  mocks.update.mockResolvedValue({});
});

describe("delivery mode action", () => {
  it("writes only the mode with the authenticated actor", async () => {
    expect(await setCampaignDeliveryModeAction("demo", "spread")).toEqual({ ok: true });
    expect(mocks.update).toHaveBeenCalledWith("demo", { deliveryMode: "spread" }, { by: TEST_ACTOR });
    expect(mocks.revalidate).toHaveBeenCalledWith("/schedule");
  });
  it("refuses an unsupported backend", async () => {
    mocks.capabilities.mockResolvedValue({ enabled: true, affectsProduction: true, fields: { campaigns: ["deliveryMode"] }, delete: [] });
    expect((await setCampaignDeliveryModeAction("demo", "spread")).ok).toBe(false);
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("refuses invalid modes and read-only requests before reading the bot", async () => {
    expect((await setCampaignDeliveryModeAction("demo", "invalid" as "spread")).ok).toBe(false);
    mocks.writable = false;
    expect((await setCampaignDeliveryModeAction("demo", "spread")).ok).toBe(false);
    expect(mocks.capabilities).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
