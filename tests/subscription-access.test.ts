import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubscriptionStore } from "./subscription-store";
import { DAY_MS, startTrial } from "@/src/domains/subscription.mjs";
vi.unmock("@/src/lib/workspace");
let db: SubscriptionStore;
const adminAuth = { getUserByEmail: vi.fn() };
vi.mock("@/src/lib/firebase-admin", () => ({ firestoreAdmin: () => db, firebaseAdminAuth: () => adminAuth }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`REDIRECT ${path}`); } }));
vi.mock("@/src/config", async original => ({ ...await original<typeof import("@/src/config")>(),
  WRITES_ENABLED: true, ACCOUNT_WRITES_ENABLED: true, BOT_PROVISIONING: "railway" }));
import { getOperator } from "@/src/lib/auth";
import { botTarget, forgetCachedWorkspaces, getWorkspace, requireWorkspace, targetForWorkspace } from "@/src/lib/workspace";
import { writeDenial } from "@/src/lib/workspace-guard";
import { requireOnboarding } from "@/src/lib/onboarding";
import { suggestCaptionAction } from "@/app/campaigns/caption-ai-actions";
import { POST as batch } from "@/app/api/live/batch/route";
import { POST as upload } from "@/app/api/campaigns/uploads/route";
import { POST as provision } from "@/app/api/bot/provision/route";
import { GET as accounts } from "@/app/api/accounts/[[...path]]/route";

const NOW = Date.parse("2026-12-21T13:00:00.000Z");
const ID = "workspace-one";
const fetchSpy = vi.fn(() => { throw new Error("Should never reach a bot or paid service"); });
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW); vi.stubEnv("BOT_TOKEN_SECRET", "x".repeat(40));
  vi.stubGlobal("fetch", fetchSpy); fetchSpy.mockClear();
  adminAuth.getUserByEmail.mockReset();
  vi.mocked(getOperator).mockResolvedValue({ uid: "test-operator", name: "Owner", email: "owner@example.com" });
  db = new SubscriptionStore(); forgetCachedWorkspaces();
  db.rows.set("consoleUsers/test-operator", { workspaceId: ID });
  db.rows.set(`workspaces/${ID}`, { name: "One", ownerUid: "test-operator", bot: { baseUrl: "https://one.example" },
    onboarding: { status: "done" }, subscription: startTrial(undefined, NOW - 8 * DAY_MS) });
});
afterEach(() => { expect(fetchSpy).not.toHaveBeenCalled(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const post = (path: string, body: unknown) => new Request(`https://console.example${path}`, {
  method: "POST", headers: { origin: "https://console.example", host: "console.example", "content-type": "application/json" }, body: JSON.stringify(body),
});

describe("server-enforced subscription expiry", () => {
  it("exempts an admin-owned workspace from expiry for pages, actions and bot access", async () => {
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "owner@example.com");
    adminAuth.getUserByEmail.mockResolvedValue({ uid: "test-operator", email: "owner@example.com", emailVerified: true });
    expect(await requireWorkspace()).toMatchObject({ subscriptionExempt: true });
    await expect(botTarget()).resolves.toMatchObject({ workspaceId: ID });
    expect(await writeDenial({ uid: "test-operator", name: "Owner", email: "owner@example.com" }, "campaigns")).toBeNull();
  });

  it("does not trust a forged exemption or email in the workspace record", async () => {
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "developer@example.com");
    adminAuth.getUserByEmail.mockResolvedValue({ uid: "real-admin", email: "developer@example.com", emailVerified: true });
    Object.assign(db.rows.get(`workspaces/${ID}`)!, { subscriptionExempt: true, email: "developer@example.com", ownerEmail: "developer@example.com" });
    await expect(requireWorkspace()).rejects.toThrow("REDIRECT /subscription");
    expect((await getWorkspace())!.subscriptionExempt).toBeUndefined();
  });

  it("restores expiry when the admin setting is removed", async () => {
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "owner@example.com");
    adminAuth.getUserByEmail.mockResolvedValue({ uid: "test-operator", email: "owner@example.com", emailVerified: true });
    await expect(requireWorkspace()).resolves.toMatchObject({ subscriptionExempt: true });
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "");
    await expect(requireWorkspace()).rejects.toThrow("REDIRECT /subscription");
  });

  it("shares the owner's exemption with teammates", async () => {
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "owner@example.com");
    adminAuth.getUserByEmail.mockResolvedValue({ uid: "test-operator", email: "owner@example.com", emailVerified: true });
    const teammate = { uid: "teammate", email: "teammate@example.com", name: "Teammate" };
    db.rows.set("consoleUsers/teammate", { workspaceId: ID });
    db.rows.get(`workspaces/${ID}`)!.members = { teammate: { role: "admin", email: teammate.email, name: teammate.name } };
    vi.mocked(getOperator).mockResolvedValue(teammate);
    await expect(requireWorkspace()).resolves.toMatchObject({ subscriptionExempt: true });
    expect(await writeDenial(teammate, "campaigns")).toBeNull();
  });

  it("does not exempt another owner's workspace just because the configured admin joins it", async () => {
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "owner@example.com");
    adminAuth.getUserByEmail.mockResolvedValue({ uid: "test-operator", email: "owner@example.com", emailVerified: true });
    Object.assign(db.rows.get(`workspaces/${ID}`)!, { ownerUid: "another-owner",
      members: { "test-operator": { role: "admin", email: "owner@example.com", name: "Owner" } } });
    await expect(requireWorkspace()).rejects.toThrow("REDIRECT /subscription");
  });

  it("redirects pages and onboarding before any bot call while keeping account access", async () => {
    await expect(requireWorkspace()).rejects.toThrow("REDIRECT /subscription");
    await expect(requireOnboarding("bot")).rejects.toThrow("REDIRECT /subscription");
    await expect(requireWorkspace({ allowExpired: true })).resolves.toMatchObject({ id: ID });
  });

  it("blocks direct bot-target access with 402", async () => {
    await expect(botTarget()).rejects.toMatchObject({ status: 402 });
    const workspace = (await getWorkspace())!;
    expect(() => targetForWorkspace(workspace)).toThrow();
  });

  it("denies actions and paid AI before spending any provider credits", async () => {
    expect(await writeDenial({ uid: "test-operator", name: "Owner", email: "owner@example.com" }, "campaigns"))
      .toMatchObject({ ok: false, detail: expect.stringContaining("subscription") });
    expect(await suggestCaptionAction({ caption: "A caption", prompt: "Improve this", history: [] }))
      .toMatchObject({ ok: false, detail: expect.stringContaining("subscription") });
  });

  it("blocks direct batched reads, uploads, bot provisioning and account API requests", async () => {
    expect((await batch(post("/api/live/batch", { requests: [{ id: "one", view: "navigation", query: "" }] }))).status).toBe(402);
    expect((await upload(post("/api/campaigns/uploads", {}))).status).toBe(402);
    expect((await provision(post("/api/bot/provision", {}))).status).toBe(402);
    expect((await accounts(new Request("https://console.example/api/accounts"), { params: Promise.resolve({ path: [] }) })).status).toBe(402);
  });

  it("applies the same expiry to invited administrators", async () => {
    const member = { uid: "member-user", name: "Member", email: "member@example.com" };
    db.rows.set("consoleUsers/member-user", { workspaceId: ID });
    db.rows.get(`workspaces/${ID}`)!.members = { "member-user": { role: "admin", name: "Member", email: "member@example.com" } };
    vi.mocked(getOperator).mockResolvedValue(member);
    await expect(requireWorkspace()).rejects.toThrow("REDIRECT /subscription");
    expect(await writeDenial(member, "campaigns")).toMatchObject({ ok: false });
  });

  it("expires at the exact server deadline even if a workspace was previously cached", async () => {
    const trial = startTrial(undefined, NOW - 7 * DAY_MS + 1);
    db.rows.get(`workspaces/${ID}`)!.subscription = trial;
    await expect(botTarget()).resolves.toMatchObject({ workspaceId: ID });
    vi.setSystemTime(NOW + 1);
    await expect(botTarget()).rejects.toMatchObject({ status: 402 });
  });
});
