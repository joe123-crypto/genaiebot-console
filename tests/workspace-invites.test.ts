import { beforeEach, describe, expect, it, vi } from "vitest";
import { firestoreFake } from "./fixtures/firestore";

/**
 * Invite links against the real registry code and an in-memory Firestore:
 * who may make one, what accepting one does to the joiner's pointer, and the
 * cases that must refuse -- a used, expired or withdrawn link, a full
 * workspace, and an owner who would strand the people in theirs.
 */
vi.unmock("@/src/lib/workspace");
const fake = firestoreFake();
vi.mock("@/src/lib/firebase-admin", () => ({ firestoreAdmin: () => fake.db }));

const { getOperator } = await import("@/src/lib/auth");
const { forgetCachedWorkspaces, getWorkspace } = await import("@/src/lib/workspace");
const { acceptInvite, createInvite, currentHome, inviteId, listInvites, previewInvite, revokeInvite } =
  await import("@/src/lib/workspace-members");
const { READ_ACCESS, PRESETS, memberOf } = await import("@/src/domains/workspace-access");

type Person = { uid: string; email: string; name: string };
const person = (name: string): Person => ({ uid: `uid-${name}`, email: `${name}@example.com`, name });
const ALICE = person("alice"), BOB = person("bob"), CAROL = person("carol");
const as = (who: Person) => { vi.mocked(getOperator).mockResolvedValue(who); };

function home(owner: Person, id: string, fields: Record<string, unknown> = {}) {
  fake.put(`consoleUsers/${owner.uid}`, { email: owner.email, workspaceId: id });
  fake.put(`workspaces/${id}`, { name: `${owner.name}'s`, ownerUid: owner.uid, bot: null, onboarding: { status: "done" }, ...fields });
}

async function invite(by: Person, request: { role?: string; access?: unknown } = {}) {
  as(by);
  const created = await createInvite(by, { role: request.role ?? "member", access: request.access ?? READ_ACCESS });
  if (!created.ok) throw new Error(created.detail);
  return created.token;
}

beforeEach(() => {
  fake.reset();
  forgetCachedWorkspaces();
  home(ALICE, "wk-alice1", { bot: { baseUrl: "https://alice-bot.example" } });
});

describe("making a link", () => {
  it("stores only the token's hash, for seven days", async () => {
    const token = await invite(ALICE);
    const stored = fake.read(`workspaceInvites/${inviteId(token)}`)!;
    expect(stored).toMatchObject({ workspaceId: "wk-alice1", createdBy: ALICE.uid, role: "member", access: READ_ACCESS });
    expect(JSON.stringify(fake.paths())).not.toContain(token);
    const days = ((stored.expiresAt as { toMillis(): number }).toMillis() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(await listInvites((await getWorkspace())!)).toHaveLength(1);
  });

  it("is refused to a member, and an admin link to anyone but the owner", async () => {
    fake.put("workspaces/wk-alice1", { ...fake.read("workspaces/wk-alice1"),
      members: { [BOB.uid]: { role: "member" }, [CAROL.uid]: { role: "admin" } } });
    for (const who of [BOB, CAROL]) fake.put(`consoleUsers/${who.uid}`, { workspaceId: "wk-alice1", joined: { workspaceId: "wk-alice1" } });
    as(BOB);
    expect(await createInvite(BOB, { role: "member", access: READ_ACCESS })).toMatchObject({ ok: false, detail: expect.stringMatching(/owner or an admin/) });
    as(CAROL);
    expect(await createInvite(CAROL, { role: "admin", access: READ_ACCESS })).toMatchObject({ ok: false, detail: expect.stringMatching(/Only the workspace's owner/) });
    expect(await createInvite(CAROL, { role: "member", access: READ_ACCESS })).toMatchObject({ ok: true });
  });

  it("never offers more links than there are seats", async () => {
    for (let i = 0; i < 4; i++) await invite(ALICE);
    expect(await createInvite(ALICE, { role: "member", access: READ_ACCESS })).toMatchObject({ ok: false, detail: expect.stringMatching(/hold the last seats/) });
  });

  it("can be withdrawn, only from its own workspace", async () => {
    const token = await invite(ALICE);
    home(BOB, "wk-bobbb1");
    as(BOB);
    await revokeInvite(BOB, inviteId(token));
    expect(fake.read(`workspaceInvites/${inviteId(token)}`)!.revokedAt).toBeUndefined();
    as(ALICE);
    await revokeInvite(ALICE, inviteId(token));
    expect((await previewInvite(token)).state).toBe("revoked");
    expect(await listInvites((await getWorkspace())!)).toHaveLength(0);
  });
});

describe("accepting a link", () => {
  it("takes someone with a workspace of their own in, and remembers theirs", async () => {
    const token = await invite(ALICE, { access: PRESETS.editor.access });
    home(BOB, "wk-bobbb1");
    as(BOB);
    expect(await currentHome(BOB)).toMatchObject({ workspaceId: "wk-bobbb1", owns: true, others: 0 });
    expect(await acceptInvite(BOB, token)).toEqual({ ok: true, workspaceId: "wk-alice1" });
    expect(fake.read(`consoleUsers/${BOB.uid}`)).toMatchObject({
      workspaceId: "wk-alice1", joined: { workspaceId: "wk-alice1" }, previousWorkspaceId: "wk-bobbb1",
    });
    // Their own is left exactly as it was.
    expect(fake.read("workspaces/wk-bobbb1")).toMatchObject({ ownerUid: BOB.uid });
    const workspace = await getWorkspace();
    expect(workspace!.id).toBe("wk-alice1");
    expect(memberOf(workspace!, BOB.uid)).toEqual({ role: "member", access: PRESETS.editor.access });
    expect((await previewInvite(token)).state).toBe("used");
  });

  it("gives a first-time visitor no workspace of their own", async () => {
    const token = await invite(ALICE);
    as(BOB);
    expect(await currentHome(BOB)).toBeNull();
    expect(await acceptInvite(BOB, token)).toMatchObject({ ok: true });
    expect(fake.read(`consoleUsers/${BOB.uid}`)).toMatchObject({ workspaceId: "wk-alice1", previousWorkspaceId: null });
    expect(fake.paths().filter((path) => /^workspaces\/[^/]+$/.test(path))).toEqual(["workspaces/wk-alice1"]);
  });

  it("works once", async () => {
    const token = await invite(ALICE);
    as(BOB); await acceptInvite(BOB, token);
    as(CAROL);
    expect(await acceptInvite(CAROL, token)).toMatchObject({ ok: false, detail: expect.stringMatching(/already been used/) });
    expect(Object.keys(fake.read("workspaces/wk-alice1")!.members as object)).toEqual([BOB.uid]);
  });

  it("refuses an expired or unknown link", async () => {
    const token = await invite(ALICE);
    const path = `workspaceInvites/${inviteId(token)}`;
    fake.put(path, { ...fake.read(path), expiresAt: new Date(Date.now() - 1000) });
    as(BOB);
    expect(await acceptInvite(BOB, token)).toMatchObject({ ok: false, detail: expect.stringMatching(/expired/) });
    expect(await acceptInvite(BOB, "x".repeat(43))).toMatchObject({ ok: false, detail: expect.stringMatching(/not valid/) });
    expect(await acceptInvite(BOB, "short")).toMatchObject({ ok: false });
  });

  it("refuses when the workspace is full, whatever links are out", async () => {
    const token = await invite(ALICE);
    const members = Object.fromEntries(["d", "e", "f", "g"].map((n) => [`uid-${n}`, { role: "member" }]));
    fake.put("workspaces/wk-alice1", { ...fake.read("workspaces/wk-alice1"), members });
    expect((await previewInvite(token)).state).toBe("full");
    as(BOB);
    expect(await acceptInvite(BOB, token)).toMatchObject({ ok: false, detail: expect.stringMatching(/5 people/) });
  });

  it("refuses an owner who would leave other people behind", async () => {
    const token = await invite(ALICE);
    home(BOB, "wk-bobbb1", { members: { [CAROL.uid]: { role: "member" } } });
    as(BOB);
    expect(await currentHome(BOB)).toMatchObject({ owns: true, others: 1 });
    expect(await acceptInvite(BOB, token)).toMatchObject({ ok: false, detail: expect.stringMatching(/Hand it over/) });
    expect(fake.read(`consoleUsers/${BOB.uid}`)).toMatchObject({ workspaceId: "wk-bobbb1" });
  });

  it("moves someone from one joined workspace to another, keeping the home they came from", async () => {
    home(CAROL, "wk-carol1");
    const first = await invite(CAROL);
    home(BOB, "wk-bobbb1");
    as(BOB); await acceptInvite(BOB, first);
    const second = await invite(ALICE);
    as(BOB);
    expect(await acceptInvite(BOB, second)).toMatchObject({ ok: true });
    expect(fake.read(`consoleUsers/${BOB.uid}`)).toMatchObject({ workspaceId: "wk-alice1", previousWorkspaceId: "wk-bobbb1" });
    expect(fake.read("workspaces/wk-carol1")!.members).toEqual({});
  });

  it("leaves a link unused for someone already in the workspace", async () => {
    const token = await invite(ALICE);
    as(ALICE);
    expect(await acceptInvite(ALICE, token)).toEqual({ ok: true, workspaceId: "wk-alice1" });
    expect((await previewInvite(token)).state).toBe("valid");
  });
});
