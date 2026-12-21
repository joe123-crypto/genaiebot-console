import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubscriptionStore } from "./subscription-store";
import { DAY_MS, grantSubscription, startTrial } from "@/src/domains/subscription.mjs";
import { newRun, readyRun, withResources } from "@/src/domains/provision-run";

const NOW = Date.parse("2026-12-21T13:00:00.000Z");
const ID = "workspace-one";
let db: SubscriptionStore;
let deployments: { id: string; status: string }[];
const adminAuth = { getUserByEmail: vi.fn() };
vi.mock("@/src/lib/firebase-admin", () => ({ firestoreAdmin: () => db, firebaseAdminAuth: () => adminAuth }));
vi.mock("@/src/config", async original => ({ ...await original<typeof import("@/src/config")>(),
  RAILWAY_PROVISIONING: { token: "private-token", projectId: "project", environmentId: "environment", templateServiceId: "template" } }));
vi.mock("@/src/lib/railway-bot", () => ({
  serviceName: (id: string) => `bot-${id}`,
  listServices: vi.fn(), readServiceVariables: vi.fn(), listServiceDeployments: vi.fn(),
  stopDeployment: vi.fn(), deployService: vi.fn(), readDeploymentStatus: vi.fn(),
}));
vi.mock("@/src/lib/bot-connect", () => ({ checkBot: vi.fn(), checkBotAccountControls: vi.fn() }));
import * as hosting from "@/src/lib/railway-bot";
import { checkBot, checkBotAccountControls } from "@/src/lib/bot-connect";
import { reconcileSubscriptions } from "@/src/lib/subscription-runtime";
import { POST } from "@/app/api/internal/subscriptions/reconcile/route";

const row = () => db.rows.get(`workspaces/${ID}`)!;
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW); vi.resetAllMocks();
  db = new SubscriptionStore();
  deployments = [{ id: "old-deployment", status: "SUCCESS" }];
  db.rows.set(`workspaces/${ID}`, { name: "One", ownerUid: "owner", onboarding: { status: "done" },
    bot: { baseUrl: "https://one.example" }, subscription: startTrial(undefined, NOW - 8 * DAY_MS),
    provisioning: readyRun(withResources(newRun(NOW - 8 * DAY_MS), { serviceId: "service-one", volumeId: "volume-one" }, NOW - 8 * DAY_MS), NOW - 8 * DAY_MS),
    lineLinkedBy: { default: { uid: "owner", name: "Owner" } } });
  vi.mocked(hosting.listServices).mockResolvedValue([{ id: "service-one", name: `bot-${ID}` }]);
  vi.mocked(hosting.readServiceVariables).mockResolvedValue({ GENAIE_WORKSPACE_ID: ID });
  vi.mocked(hosting.listServiceDeployments).mockImplementation(async () => structuredClone(deployments));
  vi.mocked(hosting.stopDeployment).mockImplementation(async (id) => { deployments.find(d => d.id === id)!.status = "REMOVED"; });
  vi.mocked(hosting.deployService).mockImplementation(async () => { deployments.push({ id: "new-deployment", status: "DEPLOYING" }); return "new-deployment"; });
  vi.mocked(hosting.readDeploymentStatus).mockImplementation(async id => deployments.find(d => d.id === id)?.status ?? "REMOVED");
  vi.mocked(checkBot).mockResolvedValue(undefined);
  vi.mocked(checkBotAccountControls).mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("subscription background bot control", () => {
  it("never stops an expired admin-owned bot", async () => {
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "developer@example.com");
    adminAuth.getUserByEmail.mockResolvedValue({ uid: "owner", email: "developer@example.com", emailVerified: true });
    expect((await reconcileSubscriptions({ now: NOW })).checked).toBe(0);
    expect(hosting.stopDeployment).not.toHaveBeenCalled();
  });

  it("resumes a previously suspended bot after its owner is configured as admin", async () => {
    await reconcileSubscriptions({ now: NOW });
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "developer@example.com");
    adminAuth.getUserByEmail.mockResolvedValue({ uid: "owner", email: "developer@example.com", emailVerified: true });
    await reconcileSubscriptions({ now: NOW });
    expect(hosting.deployService).toHaveBeenCalledTimes(1);
    deployments.find(d => d.id === "new-deployment")!.status = "SUCCESS";
    expect((await reconcileSubscriptions({ now: NOW })).resumed).toContain(ID);
  });

  it("stops exempting a bot when the admin setting is removed", async () => {
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "developer@example.com");
    adminAuth.getUserByEmail.mockResolvedValue({ uid: "owner", email: "developer@example.com", emailVerified: true });
    await reconcileSubscriptions({ now: NOW });
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "");
    expect((await reconcileSubscriptions({ now: NOW })).suspended).toContain(ID);
  });

  it("does not stop bots when the configured identity cannot be verified during an outage", async () => {
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "developer@example.com");
    adminAuth.getUserByEmail.mockRejectedValue(new Error("identity service unavailable"));
    await expect(reconcileSubscriptions({ now: NOW })).rejects.toThrow();
    expect(hosting.stopDeployment).not.toHaveBeenCalled();
  });

  it("stops expired bots without a page visit and preserves all state", async () => {
    db.rows.set(`workspaces/${ID}/campaigns/one`, { enabled: true });
    const original = structuredClone(row());
    const result = await reconcileSubscriptions({ now: NOW });
    expect(result.suspended).toEqual([ID]);
    expect(hosting.stopDeployment).toHaveBeenCalledWith("old-deployment", false);
    expect(row().bot).toEqual(original.bot);
    expect(row().provisioning).toEqual(original.provisioning);
    expect(row().lineLinkedBy).toEqual(original.lineLinkedBy);
    expect(db.rows.get(`workspaces/${ID}/campaigns/one`)).toEqual({ enabled: true });
    expect(row().subscriptionRuntime).toMatchObject({ state: "suspended" });
    expect(row().subscriptionRuntime.lease).toBeUndefined();
    expect(hosting.deployService).not.toHaveBeenCalled();
  });

  it("cancels queued deployments as well as stopping an overlapping live one", async () => {
    deployments.push({ id: "queued", status: "QUEUED" });
    await reconcileSubscriptions({ now: NOW });
    expect(hosting.stopDeployment).toHaveBeenCalledWith("queued", true);
    expect(deployments.every(d => d.status === "REMOVED")).toBe(true);
  });

  it("does not report suspension until hosting confirms it", async () => {
    vi.mocked(hosting.stopDeployment).mockResolvedValue(undefined);
    const result = await reconcileSubscriptions({ now: NOW });
    expect(result.suspended).toEqual([]);
    expect(result.waiting).toContain(ID);
    expect(row().subscriptionRuntime.state).toBe("suspending");
  });

  it("retries failed shutdowns without exposing provider diagnostics", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(hosting.stopDeployment).mockRejectedValueOnce(new Error("private token secret"));
    const failed = await reconcileSubscriptions({ now: NOW });
    expect(failed.failed).toHaveLength(1);
    expect(JSON.stringify(failed)).not.toContain("private token");
    expect(row().subscriptionRuntime.state).toBe("error");
    expect((await reconcileSubscriptions({ now: NOW + 60_000 })).suspended).toContain(ID);
    vi.restoreAllMocks();
  });

  it("restarts the existing service once after payment and verifies readiness later", async () => {
    await reconcileSubscriptions({ now: NOW });
    row().subscription = grantSubscription(row().subscription, 30, NOW);
    expect((await reconcileSubscriptions({ now: NOW })).waiting).toContain(ID);
    expect(hosting.deployService).toHaveBeenCalledTimes(1);
    expect(hosting.deployService).toHaveBeenCalledWith("service-one");
    await reconcileSubscriptions({ now: NOW + 60_000 });
    expect(hosting.deployService).toHaveBeenCalledTimes(1);
    deployments.find(d => d.id === "new-deployment")!.status = "SUCCESS";
    const result = await reconcileSubscriptions({ now: NOW + 120_000 });
    expect(result.resumed).toContain(ID);
    expect(checkBot).toHaveBeenCalledWith("https://one.example", expect.objectContaining({ id: ID }));
    expect(checkBotAccountControls).toHaveBeenCalled();
    expect(row().subscriptionRuntime.state).toBe("running");
    expect(row().subscription.paidUntil).toBe(new Date(NOW + 30 * DAY_MS).toISOString());
  });

  it("retains paid access and retries readiness failures without another deployment", async () => {
    await reconcileSubscriptions({ now: NOW });
    row().subscription = grantSubscription(row().subscription, 30, NOW);
    await reconcileSubscriptions({ now: NOW });
    deployments.find(d => d.id === "new-deployment")!.status = "SUCCESS";
    vi.mocked(checkBot).mockRejectedValueOnce(new Error("not ready"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await reconcileSubscriptions({ now: NOW })).failed).toHaveLength(1);
    expect(row().subscription.paidUntil).toBeTruthy();
    expect((await reconcileSubscriptions({ now: NOW + 60_000 })).resumed).toContain(ID);
    expect(hosting.deployService).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("does not redeploy when a previous deploy response was lost", async () => {
    await reconcileSubscriptions({ now: NOW });
    row().subscription = grantSubscription(row().subscription, 30, NOW);
    vi.mocked(hosting.deployService).mockRejectedValueOnce(new Error("timeout"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await reconcileSubscriptions({ now: NOW });
    await reconcileSubscriptions({ now: NOW + 60_000 });
    expect(hosting.deployService).toHaveBeenCalledTimes(1);
    expect(row().subscriptionRuntime.deployRequestedAt).toBeTruthy();
    vi.restoreAllMocks();
  });

  it.each(["deletion", "provisioning", "release", "subscription"])("waits for a %s operation", async kind => {
    const lease = { holder: "other", until: new Date(NOW + 60_000).toISOString() };
    if (kind === "deletion") row().deletingAt = new Date(NOW).toISOString();
    if (kind === "provisioning") row().provisioning.lease = lease;
    if (kind === "release") row().release = { lease };
    if (kind === "subscription") row().subscriptionRuntime = { lease };
    expect((await reconcileSubscriptions({ now: NOW })).waiting).toContain(ID);
    expect(hosting.stopDeployment).not.toHaveBeenCalled();
  });

  it("refuses a service assigned to another workspace", async () => {
    vi.mocked(hosting.readServiceVariables).mockResolvedValue({ GENAIE_WORKSPACE_ID: "workspace-other" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await reconcileSubscriptions({ now: NOW })).failed).toHaveLength(1);
    expect(hosting.stopDeployment).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("accepts an explicitly verified manual service mapping", async () => {
    delete row().provisioning;
    row().subscriptionBot = { serviceId: "service-one", projectId: "project", environmentId: "environment", verifiedAt: new Date(NOW).toISOString() };
    vi.mocked(hosting.listServices).mockResolvedValue([{ id: "service-one", name: "manually-named-bot" }]);
    expect((await reconcileSubscriptions({ now: NOW })).suspended).toContain(ID);
  });

  it("never enrolls or stops an unmigrated bot", async () => {
    delete row().subscription;
    expect((await reconcileSubscriptions({ now: NOW })).checked).toBe(0);
    expect(hosting.stopDeployment).not.toHaveBeenCalled();
  });
});

describe("privileged reconciliation endpoint", () => {
  it("rejects unauthenticated browser calls before reading workspace data", async () => {
    expect((await POST(undefined as never)).status).toBe(401);
    expect(hosting.listServices).not.toHaveBeenCalled();
  });
  it("accepts a targeted CLI request only with the scheduler credential", async () => {
    vi.stubEnv("FLEET_TICK_TOKEN", "x".repeat(40));
    const request = new Request("https://console.example/api/internal/subscriptions/reconcile", {
      method: "POST", headers: { authorization: `Bearer ${"x".repeat(40)}`, "content-type": "application/json" }, body: JSON.stringify({ workspaceId: ID }),
    });
    const response = await POST(request);
    expect(response.status).toBe(200);
    expect((await response.json()).suspended).toContain(ID);
  });
  it("rejects oversized streamed bodies before any hosting operation", async () => {
    vi.stubEnv("FLEET_TICK_TOKEN", "x".repeat(40));
    const request = new Request("https://console.example/api/internal/subscriptions/reconcile", {
      method: "POST", headers: { authorization: `Bearer ${"x".repeat(40)}` }, body: "x".repeat(1025),
    });
    expect((await POST(request)).status).toBe(413);
    expect(hosting.stopDeployment).not.toHaveBeenCalled();
  });
});
