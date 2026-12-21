import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubscriptionStore } from "./subscription-store";
import { DAY_MS, grantSubscription, pendingSubscription, startTrial } from "@/src/domains/subscription.mjs";
import { TEST_WORKSPACE } from "./auth-fixture";
let db: SubscriptionStore;
vi.mock("@/src/lib/firebase-admin", () => ({ firestoreAdmin: () => db }));
import { connectBot } from "@/src/lib/bot-connect";
const NOW = Date.parse("2026-12-21T13:00:00.000Z");
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW); vi.stubEnv("BOT_TOKEN_SECRET", "x".repeat(40));
  db = new SubscriptionStore();
  db.rows.set(`workspaces/${TEST_WORKSPACE.id}`, { bot: null, ownerUid: TEST_WORKSPACE.ownerUid, subscription: pendingSubscription() });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ writes: { workspace: TEST_WORKSPACE.id } })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });
describe("trial activation when a bot is connected", () => {
  it("records bot readiness and trial dates together with one audit event", async () => {
    await connectBot({ ...TEST_WORKSPACE, bot: null }, "https://bot.example");
    const row = db.rows.get(`workspaces/${TEST_WORKSPACE.id}`)!;
    expect(row.bot).toEqual({ baseUrl: "https://bot.example" });
    expect(row.subscription.trialStartedAt).toBe(new Date(NOW).toISOString());
    expect(row.subscription.trialEndsAt).toBe(new Date(NOW + 7 * DAY_MS).toISOString());
    expect([...db.rows.keys()].filter(k => k.includes("subscriptionEvents"))).toHaveLength(1);
  });
  it("starts no trial if the bot handshake fails", async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ writes: { workspace: "someone-else" } }));
    await expect(connectBot({ ...TEST_WORKSPACE, bot: null }, "https://bot.example")).rejects.toThrow();
    expect(db.rows.get(`workspaces/${TEST_WORKSPACE.id}`)!.subscription).toEqual(pendingSubscription());
  });
  it("keeps original trial dates when recreating a paid workspace's bot", async () => {
    const trial = startTrial(undefined, NOW - 8 * DAY_MS);
    db.rows.get(`workspaces/${TEST_WORKSPACE.id}`)!.subscription = grantSubscription(trial, 30, NOW);
    await connectBot({ ...TEST_WORKSPACE, bot: null }, "https://bot.example");
    expect(db.rows.get(`workspaces/${TEST_WORKSPACE.id}`)!.subscription.trialStartedAt).toBe(trial.trialStartedAt);
    expect([...db.rows.keys()].filter(k => k.includes("subscriptionEvents"))).toHaveLength(0);
  });
});
