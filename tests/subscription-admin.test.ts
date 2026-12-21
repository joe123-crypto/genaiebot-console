import { beforeEach, describe, expect, it, vi } from "vitest";
import { subscriptionCommand, verifyRailwayMapping } from "@/scripts/subscription-admin.mjs";
import { DAY_MS, startTrial } from "@/src/domains/subscription.mjs";
import { SubscriptionStore } from "./subscription-store";

const NOW = Date.parse("2026-12-21T13:00:00.000Z");
const ID = "workspace-one";
let db: SubscriptionStore;
const mapping = { serviceId: "service-one", projectId: "project", environmentId: "environment", verifiedAt: new Date(NOW).toISOString() };
const verifyMapping = vi.fn(async () => mapping);
const options = { workspace: ID, days: "30", reference: "receipt-1" };
const command = (action: string, opts: Record<string, unknown> = {}, extra = {}) => subscriptionCommand(action, { ...options, ...opts }, { db, now: NOW, verifyMapping, ...extra });
beforeEach(() => {
  db = new SubscriptionStore();
  db.rows.set(`workspaces/${ID}`, { name: "One", ownerUid: "owner", bot: { baseUrl: "https://one.example" },
    subscription: startTrial(undefined, NOW), provisioning: { railway: { serviceId: "service-one" } } });
  verifyMapping.mockClear();
});

describe("manual subscription administration", () => {
  it("previews mutations without changing stored state", async () => {
    const before = structuredClone(db.rows);
    expect(await command("grant")).toContain("Would grant");
    expect(await command("revoke", { reason: "testing" })).toContain("Would revoke");
    expect(db.rows).toEqual(before);
  });

  it("grants once, audits it, and never applies concurrent duplicate references twice", async () => {
    await Promise.all([command("grant", { write: true }), command("grant", { write: true })]);
    expect(db.rows.get(`workspaces/${ID}`)?.subscription.paidUntil).toBe(new Date(NOW + 37 * DAY_MS).toISOString());
    expect([...db.rows.keys()].filter(key => key.includes("subscriptionEvents"))).toHaveLength(1);
    expect(await command("grant", { write: true })).toContain("already applied");
    await expect(command("grant", { write: true, days: "60" })).rejects.toThrow(/different duration/);
  });

  it("preserves successful payment if immediate restart fails", async () => {
    const reconcile = vi.fn(async () => { throw new Error("network failure"); });
    expect(await command("grant", { write: true }, { reconcile })).toContain("payment recorded");
    expect(db.rows.get(`workspaces/${ID}`)?.subscription.paidUntil).toBeTruthy();
    expect(reconcile).toHaveBeenCalledWith(ID);
  });

  it("refuses reusing a payment reference for another workspace", async () => {
    await command("grant", { write: true });
    db.rows.set("workspaces/workspace-other", structuredClone(db.rows.get(`workspaces/${ID}`)!));
    await expect(command("grant", { workspace: "workspace-other", write: true })).rejects.toThrow(/another workspace/);
  });

  it("revokes without deleting bot state or campaigns", async () => {
    db.rows.set(`workspaces/${ID}/campaigns/campaign-one`, { enabled: true });
    const bot = db.rows.get(`workspaces/${ID}`)?.bot;
    await command("revoke", { write: true, reason: "Payment reversed" });
    expect(db.rows.get(`workspaces/${ID}`)?.subscription.revokedAt).toBe(new Date(NOW).toISOString());
    expect(db.rows.get(`workspaces/${ID}`)?.bot).toEqual(bot);
    expect(db.rows.get(`workspaces/${ID}/campaigns/campaign-one`)).toEqual({ enabled: true });
  });

  it("refuses a mutation during a runtime operation", async () => {
    db.rows.get(`workspaces/${ID}`)!.subscriptionRuntime = { lease: { holder: "worker", until: new Date(NOW + 60_000).toISOString() } };
    await expect(command("grant", { write: true })).rejects.toThrow(/Retry/);
  });

  it("only maps resources after successful verification", async () => {
    await command("map", { service: "service-one", write: true });
    expect(db.rows.get(`workspaces/${ID}`)?.subscriptionBot).toEqual(mapping);
    verifyMapping.mockRejectedValueOnce(new Error("wrong workspace"));
    await expect(command("map", { service: "another-service", write: true })).rejects.toThrow(/wrong workspace/);
    expect(db.rows.get(`workspaces/${ID}`)?.subscriptionBot).toEqual(mapping);
  });
});

describe("one rollout epoch for existing workspaces", () => {
  beforeEach(() => { delete db.rows.get(`workspaces/${ID}`)!.subscription; });
  it("previews migration without creating a rollout record", async () => {
    expect(await command("migrate")).toContain("seven-day trials for 1");
    expect(db.rows.has("consoleSubscriptions/rollout")).toBe(false);
    expect(db.rows.get(`workspaces/${ID}`)?.subscription).toBeUndefined();
  });

  it("never resets existing trial dates, and leaves workspaces without bots pending", async () => {
    db.rows.set("workspaces/workspace-empty", { bot: null });
    await command("migrate", { write: true });
    const first = structuredClone(db.rows.get(`workspaces/${ID}`)?.subscription);
    await subscriptionCommand("migrate", { write: true }, { db, now: NOW + 20 * DAY_MS, verifyMapping });
    expect(db.rows.get(`workspaces/${ID}`)?.subscription).toEqual(first);
    expect(db.rows.get("workspaces/workspace-empty")?.subscription).toBeUndefined();
    await expect(command("migrate", { write: true, "start-at": new Date(NOW + DAY_MS).toISOString() })).rejects.toThrow(/cannot be reset/);
  });

  it("requires mapping for manually connected bots before changing anything", async () => {
    delete db.rows.get(`workspaces/${ID}`)!.provisioning;
    await expect(command("migrate", { write: true })).rejects.toThrow(/needs subscription map/);
    expect(db.rows.has("consoleSubscriptions/rollout")).toBe(false);
  });
});

describe("Railway mapping validation", () => {
  it("rejects another workspace even if its service ID and project match", async () => {
    vi.stubEnv("BOT_RAILWAY_API_TOKEN", "token"); vi.stubEnv("BOT_RAILWAY_PROJECT_ID", "project");
    vi.stubEnv("BOT_RAILWAY_ENVIRONMENT_ID", "environment"); vi.stubEnv("BOT_TEMPLATE_SERVICE_ID", "template");
    const checkBot = vi.fn();
    const fetchImpl = vi.fn(async () => Response.json({ data: { service: { id: "service-one", projectId: "project" }, variables: { GENAIE_WORKSPACE_ID: "someone-else" } } }));
    try {
      await expect(verifyRailwayMapping(ID, { bot: { baseUrl: "https://one.example" } }, "service-one", { checkBot, fetchImpl })).rejects.toThrow(/does not match/);
      expect(checkBot).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
});
