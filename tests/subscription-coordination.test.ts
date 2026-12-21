import { beforeEach, describe, expect, it, vi } from "vitest";
import { SubscriptionStore } from "./subscription-store";
import { DAY_MS, grantSubscription, startTrial } from "@/src/domains/subscription.mjs";
import { newRun } from "@/src/domains/provision-run";
let db: SubscriptionStore;
vi.mock("@/src/lib/firebase-admin", () => ({ firestoreAdmin: () => db }));
import { claimBot } from "@/src/lib/fleet-store";
import { beginDeletion, claimRun } from "@/src/lib/provision-run";
import { TEST_WORKSPACE } from "./auth-fixture";

const NOW = Date.parse("2026-12-21T13:00:00.000Z");
const ID = TEST_WORKSPACE.id;
const row = () => db.rows.get(`workspaces/${ID}`)!;
beforeEach(() => {
  db = new SubscriptionStore();
  db.rows.set(`workspaces/${ID}`, { subscription: startTrial(undefined, NOW - 8 * DAY_MS), provisioning: newRun(NOW) });
});
describe("shared subscription operation fences", () => {
  it("does not let a release claim an expired bot, including an in-flight rollback", async () => {
    expect(await claimBot(ID, NOW)).toBeNull();
    expect(row().release).toBeUndefined();
  });
  it("keeps a paid bot out of the fleet until restart is verified", async () => {
    row().subscription = grantSubscription(row().subscription, 30, NOW);
    row().subscriptionRuntime = { state: "resuming" };
    expect(await claimBot(ID, NOW)).toBeNull();
    row().subscriptionRuntime = { state: "running" };
    expect(await claimBot(ID, NOW)).toBeTruthy();
  });
  it("holds releases, provisioning and deletion while a subscription operation owns the bot", async () => {
    row().subscription = grantSubscription(row().subscription, 30, NOW);
    row().subscriptionRuntime = { state: "resuming", lease: { holder: "worker", until: new Date(NOW + 180_000).toISOString() } };
    expect(await claimBot(ID, NOW)).toBeNull();
    expect(await claimRun(TEST_WORKSPACE, NOW)).toMatchObject({ kind: "busy" });
    await expect(beginDeletion(TEST_WORKSPACE, NOW)).rejects.toMatchObject({ detail: expect.stringContaining("paused or restarted") });
    expect(row().deletingAt).toBeUndefined();
  });
  it("still lets an expired account be deleted once the runtime operation finishes", async () => {
    row().subscriptionRuntime = { state: "suspended" };
    await expect(beginDeletion(TEST_WORKSPACE, NOW)).resolves.toBeTruthy();
    expect(row().deletingAt).toBe(new Date(NOW).toISOString());
  });
});
