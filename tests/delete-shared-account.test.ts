import { beforeEach, describe, expect, it, vi } from "vitest";
import { firestoreFake } from "./fixtures/firestore";

/**
 * Deleting an account once workspaces are shared. A member deleting theirs
 * must take only themselves out of the workspace other people still use, and
 * take the workspace they left behind with them; an owner's goes as it always
 * has, and the people in it are sent home on their next request.
 */
vi.unmock("@/src/lib/workspace");
const fake = firestoreFake();
const auth = vi.hoisted(() => ({ deleted: [] as string[] }));
vi.mock("@/src/lib/firebase-admin", () => ({
  firestoreAdmin: () => fake.db,
  firebaseAdminAuth: () => ({ deleteUser: async (uid: string) => { auth.deleted.push(uid); } }),
  AuthUnavailableError: class extends Error {},
}));
const outside = vi.hoisted(() => ({ removed: [] as string[] }));
vi.mock("@/src/lib/provision-run", async (original) => ({
  ...await original<typeof import("@/src/lib/provision-run")>(),
  beginDeletion: async () => null,
}));
vi.mock("@/src/lib/bot-teardown", async (original) => ({
  ...await original<typeof import("@/src/lib/bot-teardown")>(),
  removeProvisionedBot: async (id: string) => { outside.removed.push(`bot:${id}`); return { services: [], volumes: [] }; },
}));
vi.mock("@/src/lib/workspace-pictures", () => ({
  deleteWorkspacePictures: async (id: string) => { outside.removed.push(`pictures:${id}`); return 0; },
}));

const { getOperator } = await import("@/src/lib/auth");
const { forgetCachedWorkspaces, getWorkspace } = await import("@/src/lib/workspace");
const { deleteAccount } = await import("@/src/lib/account-deletion");

const ALICE = { uid: "uid-alice", email: "alice@example.com", name: "Alice" };
const BOB = { uid: "uid-bob", email: "bob@example.com", name: "Bob" };
const as = (who: typeof ALICE) => vi.mocked(getOperator).mockResolvedValue(who);

beforeEach(() => {
  fake.reset(); forgetCachedWorkspaces(); auth.deleted.length = 0; outside.removed.length = 0;
  fake.put("workspaces/wk-alice1", { ownerUid: ALICE.uid, bot: { baseUrl: "https://alice-bot.example" },
    members: { [BOB.uid]: { role: "member", email: BOB.email } } });
  fake.put("workspaces/wk-alice1/campaigns/sale", { name: "Sale" });
  fake.put(`consoleUsers/${ALICE.uid}`, { workspaceId: "wk-alice1" });
  fake.put("workspaces/wk-bobbb1", { ownerUid: BOB.uid, bot: null });
  fake.put("workspaces/wk-bobbb1/campaigns/old", { name: "Old" });
  fake.put(`consoleUsers/${BOB.uid}`, { workspaceId: "wk-alice1", joined: { workspaceId: "wk-alice1" }, previousWorkspaceId: "wk-bobbb1" });
});

describe("a member deleting their account", () => {
  it("leaves the shared workspace standing, and takes the one they left behind", async () => {
    as(BOB);
    await deleteAccount(BOB);
    expect(fake.read("workspaces/wk-alice1")).toMatchObject({ ownerUid: ALICE.uid, members: {} });
    expect(fake.has("workspaces/wk-alice1/campaigns/sale")).toBe(true);
    expect(outside.removed).toEqual(["bot:wk-bobbb1", "pictures:wk-bobbb1"]);
    expect(fake.has("workspaces/wk-bobbb1")).toBe(false);
    expect(fake.has("workspaces/wk-bobbb1/campaigns/old")).toBe(false);
    expect(fake.has(`consoleUsers/${BOB.uid}`)).toBe(false);
    expect(auth.deleted).toEqual([BOB.uid]);
  });

  it("never takes a workspace they left behind that is no longer theirs, or that others are in", async () => {
    fake.put("workspaces/wk-bobbb1", { ownerUid: "uid-carol", bot: null });
    as(BOB);
    await deleteAccount(BOB);
    expect(fake.has("workspaces/wk-bobbb1")).toBe(true);
    expect(outside.removed).toEqual([]);

    fake.reset(); forgetCachedWorkspaces();
    fake.put("workspaces/wk-alice1", { ownerUid: ALICE.uid, bot: null, members: { [BOB.uid]: { role: "member" } } });
    fake.put("workspaces/wk-bobbb1", { ownerUid: BOB.uid, bot: null, members: { "uid-dave": { role: "member" } } });
    fake.put(`consoleUsers/${BOB.uid}`, { workspaceId: "wk-alice1", joined: { workspaceId: "wk-alice1" }, previousWorkspaceId: "wk-bobbb1" });
    await deleteAccount(BOB);
    expect(fake.has("workspaces/wk-bobbb1")).toBe(true);
  });
});

describe("an owner deleting their account", () => {
  it("takes the workspace, and the people in it are sent home on their next request", async () => {
    as(ALICE);
    await deleteAccount(ALICE);
    expect(fake.has("workspaces/wk-alice1")).toBe(false);
    expect(outside.removed).toEqual(["bot:wk-alice1", "pictures:wk-alice1"]);
    as(BOB);
    forgetCachedWorkspaces();
    expect((await getWorkspace())!.id).toBe("wk-bobbb1");
  });
});
