import { beforeEach, expect, it, vi } from "vitest";
import { TEST_ACTOR } from "./auth-fixture";
import { randomDelivery, randomWrites, workloadDelivery, workloadWrites } from "./random-delivery-fixture";
const mocks = vi.hoisted(() => ({ enabled: true, config: vi.fn(), write: vi.fn(), denial: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/src/config", async original => ({ ...await original<typeof import("@/src/config")>(), get WRITES_ENABLED() { return mocks.enabled; } }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/src/lib/workspace-guard", () => ({ writeDenial: mocks.denial }));
vi.mock("@/src/lib/bot-client", async original => ({ ...await original<typeof import("@/src/lib/bot-client")>(), getConfiguration: mocks.config, writeConfig: mocks.write }));
import { saveRandomDeliveryAction } from "@/app/settings/actions";
beforeEach(() => { vi.clearAllMocks(); mocks.enabled = true; mocks.denial.mockResolvedValue(null); mocks.config.mockResolvedValue({ randomDelivery, writes: randomWrites }); mocks.write.mockResolvedValue({}); });
it("passes the revision to the bot's transaction with the authenticated actor", async () => {
  expect(await saveRandomDeliveryAction(false, randomDelivery.revision)).toEqual({ ok: true });
  expect(mocks.write).toHaveBeenCalledWith("settings", "defaults", { fields: { random_delivery_enabled: false }, expectedRevision: randomDelivery.revision }, { by: TEST_ACTOR });
  expect(mocks.revalidate).toHaveBeenCalledWith("/", "layout");
});
it("rejects stale revisions and unsupported platforms without writing", async () => {
  expect((await saveRandomDeliveryAction(false, "b".repeat(32))).ok).toBe(false);
  mocks.config.mockResolvedValue({ randomDelivery, writes: { ...randomWrites, randomDelivery: { ...randomWrites.randomDelivery, channels: ["whatsapp"] } } });
  expect((await saveRandomDeliveryAction(false, randomDelivery.revision)).ok).toBe(false);
  expect(mocks.write).not.toHaveBeenCalled();
});
it("enforces settings permission, read-only mode and input types before bot reads", async () => {
  mocks.denial.mockResolvedValue({ ok: false, detail: "No Settings access" });
  expect((await saveRandomDeliveryAction(false, randomDelivery.revision)).ok).toBe(false);
  mocks.denial.mockResolvedValue(null); mocks.enabled = false;
  expect((await saveRandomDeliveryAction(false, randomDelivery.revision)).ok).toBe(false);
  mocks.enabled = true;
  expect((await saveRandomDeliveryAction("yes" as unknown as boolean, randomDelivery.revision)).ok).toBe(false);
  expect(mocks.config).not.toHaveBeenCalled(); expect(mocks.write).not.toHaveBeenCalled();
});

it("saves balancing separately and rejects unsupported, stale or inactive settings", async () => {
  expect((await saveRandomDeliveryAction(true, "initial", "balance")).ok).toBe(false);
  for (const delivery of [randomDelivery, { ...workloadDelivery, enabled: false }, { ...workloadDelivery, status: "pending" }]) {
    mocks.config.mockResolvedValue({ randomDelivery: delivery, writes: workloadWrites });
    expect((await saveRandomDeliveryAction(true, "initial", "balance")).ok).toBe(false);
  }
  mocks.config.mockResolvedValue({ randomDelivery: workloadDelivery, writes: workloadWrites });
  expect((await saveRandomDeliveryAction(true, randomDelivery.revision, "balance")).ok).toBe(false);
  expect(mocks.write).not.toHaveBeenCalled();
  expect(await saveRandomDeliveryAction(true, "initial", "balance")).toEqual({ ok: true });
  expect(mocks.write).toHaveBeenCalledWith("settings", "defaults", {
    fields: { random_delivery_balance_enabled: true }, expectedRevision: "initial",
  }, { by: TEST_ACTOR });
});
