import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firestoreFake } from "./fixtures/firestore";

/**
 * WhatsApp lines in a shared workspace: who linked each one is shown to
 * everyone, and a pairing attempt's QR code only to the person who started it
 * -- scanning it links that person's phone to the bot.
 */
const fake = firestoreFake();
vi.mock("@/src/lib/firebase-admin", () => ({ firestoreAdmin: () => fake.db }));
const mockRequest = vi.hoisted(() => vi.fn());
const mockSessionRead = vi.hoisted(() => vi.fn());
vi.mock("@/src/config", async (original) => ({ ...await original<typeof import("@/src/config")>(), ACCOUNT_WRITES_ENABLED: true }));
vi.mock("@/src/lib/account-client", async (original) => ({
  ...await original<typeof import("@/src/lib/account-client")>(), accountRequest: mockRequest, readLinkSession: mockSessionRead,
}));

import { apiOperator } from "@/src/lib/auth";
import { getWorkspace, loadWorkspace, parseLineRegistry, type Workspace } from "@/src/lib/workspace";
import { PRESETS } from "@/src/domains/workspace-access";
import type { LinkSession } from '@/src/lib/account-types';
import { GET, POST } from "@/app/api/accounts/[[...path]]/route";

const OWNER = { uid: "uid-owner", email: "o@example.com", name: "Olive" };
const BOB = { uid: "uid-bob", email: "b@example.com", name: "Bob" };
const SID = "11111111-2222-3333-4444-555555555555";
const account = (fields: Record<string, unknown> = {}) => ({ id: "sales", number: null, enabled: true, linked: false, running: false,
  connected: false, repliesEnabled: false, startBlockedReason: null, hasError: false, pairingSessionId: null, ...fields });
const session = (state: LinkSession['state'] = "waiting"): LinkSession => ({ id: SID, accountId: "sales", state, qrDataUrl: state === "waiting" ? "data:image/png;base64,AAAA" : null,
  expiresAt: new Date(Date.now() + 180_000).toISOString() });
const context = (path: string[] = []) => ({ params: Promise.resolve({ path }) });
const get = (path: string[] = []) => GET(new Request("http://localhost:3000/api/accounts"), context(path));
const post = (path: string[], body: unknown = {}) => POST(new Request("http://localhost:3000/api/accounts", {
  method: "POST", headers: { origin: "http://localhost:3000", host: "localhost:3000", "content-type": "application/json" }, body: JSON.stringify(body),
}), context(path));

/** The registry as the route would load it, read from the fake each time. */
function workspace(): Workspace {
  const data = fake.read("workspaces/w-shared01")!;
  return { id: "w-shared01", name: "Shared", ownerUid: OWNER.uid, bot: { baseUrl: "https://bot.example" }, onboarding: "done",
    members: [{ uid: BOB.uid, email: BOB.email, name: BOB.name, role: "member", access: PRESETS.editor.access, joinedAt: null }],
    lines: parseLineRegistry(data.lineLinkedBy, data.linkSessions) };
}
const as = (who: typeof OWNER) => vi.mocked(apiOperator).mockResolvedValue(who);

beforeEach(() => {
  mockSessionRead.mockImplementation(async (id: string) => ({ session: await mockRequest(`/link-sessions/${id}`), etag: null }));
  fake.reset();
  fake.put("workspaces/w-shared01", { ownerUid: OWNER.uid, bot: { baseUrl: "https://bot.example" } });
  vi.mocked(getWorkspace).mockImplementation(async () => workspace());
  vi.mocked(loadWorkspace).mockImplementation(async () => workspace());
});
afterEach(() => { mockRequest.mockReset(); mockSessionRead.mockReset(); vi.useRealTimers(); });

describe("pairing a line in a shared workspace", () => {
  it('reserves the creator through late activation even when their browser stops polling', async () => {
    vi.useFakeTimers();
    const start = Date.parse('2026-12-27T12:00:00Z');
    vi.setSystemTime(start);
    as(BOB);
    const qr = session();
    mockRequest.mockResolvedValueOnce(qr);
    await post([], { id: 'sales' });
    const recorded = () => (fake.read('workspaces/w-shared01')!.linkSessions as Record<string, { uid: string; expiresAt: number }>)[SID];
    expect(recorded().expiresAt).toBe(start + 480_000);

    // An unrelated transaction after the original QR deadline must retain Bob's ownership.
    vi.setSystemTime(start + 300_000);
    const { recordSession } = await import('@/src/lib/line-registry');
    await recordSession(OWNER, workspace(), { ...qr, id: '22222222-2222-3333-4444-555555555555', accountId: 'other' });
    as(OWNER);
    expect((await get(['link-sessions', SID])).status).toBe(403);
    expect((await post(['sales', 'link'])).status).toBe(409);
    expect(recorded().uid).toBe(BOB.uid);

    // Resuming after a late accepted scan neither shortens nor slides the reservation.
    as(BOB);
    mockRequest.mockResolvedValueOnce({ ...qr, qrDataUrl: null, expiresAt: new Date(start + 479_000).toISOString() });
    expect((await post(['sales', 'link'])).status).toBe(200);
    expect(recorded().expiresAt).toBe(start + 480_000);
  });

  it.each(['expired', 'failed'] as const)('releases an observed %s attempt without attributing a linked account', async state => {
    as(BOB);
    mockRequest.mockResolvedValueOnce(session());
    await post([], { id: 'sales' });
    mockRequest.mockResolvedValueOnce(session(state));
    expect((await get(['link-sessions', SID])).status).toBe(200);
    expect(fake.read('workspaces/w-shared01')!.linkSessions).toEqual({});
    expect(fake.read('workspaces/w-shared01')!.lineLinkedBy).toEqual({});
  });

  it("keeps a member's QR code theirs: others see who is linking, not the attempt", async () => {
    as(BOB);
    mockRequest.mockResolvedValueOnce(session());
    expect((await post([], { id: "sales" })).status).toBe(200);
    expect(fake.read("workspaces/w-shared01")!.linkSessions).toMatchObject({ [SID]: { uid: BOB.uid, accountId: "sales" } });

    // Bob polls his own attempt.
    mockRequest.mockResolvedValueOnce(session());
    expect((await get(["link-sessions", SID])).status).toBe(200);

    // The owner sees the line being linked by Bob, without the session id.
    as(OWNER);
    mockRequest.mockResolvedValueOnce({ observedAt: new Date().toISOString(), accounts: [account({ pairingSessionId: SID })] });
    const listed = await (await get()).json();
    expect(listed.accounts[0]).toMatchObject({ pairingSessionId: null, pairingBy: "Bob" });

    // And cannot fetch the QR, or take the attempt over with Link.
    const peek = await get(["link-sessions", SID]);
    expect(peek.status).toBe(403);
    const takeover = await post(["sales", "link"]);
    expect(takeover.status).toBe(409);
    expect((await takeover.json()).error).toMatch(/Bob is linking sales right now/);
    expect(mockRequest).toHaveBeenCalledTimes(3);
  });

  it("records who linked a line once their scan connects, and forgets it on unlink", async () => {
    as(BOB);
    mockRequest.mockResolvedValueOnce(session());
    await post([], { id: "sales" });
    mockRequest.mockResolvedValueOnce(session("connected"));
    await get(["link-sessions", SID]);
    expect(fake.read("workspaces/w-shared01")!.lineLinkedBy).toMatchObject({ sales: { uid: BOB.uid, name: "Bob" } });
    expect(fake.read("workspaces/w-shared01")!.linkSessions).toEqual({});

    as(OWNER);
    mockRequest.mockResolvedValueOnce({ observedAt: new Date().toISOString(), accounts: [account({ linked: true, connected: true })] });
    expect((await (await get()).json()).accounts[0].linkedBy).toBe("Bob");

    mockRequest.mockResolvedValueOnce({ observedAt: new Date().toISOString(), accounts: [account()] });
    expect((await post(["sales", "unlink"])).status).toBe(200);
    expect(fake.read("workspaces/w-shared01")!.lineLinkedBy).toEqual({});
  });

  it("treats a sign-in folded into a member's account as that member, from either email", async () => {
    // What `src/lib/sign-in-alias` hands on for Bob's second Google sign-in.
    const bobSecondEmail = { ...BOB, signIn: { uid: "uid-bob-second", email: "b2@example.com" } };
    as(bobSecondEmail);
    mockRequest.mockResolvedValueOnce(session());
    await post([], { id: "sales" });
    expect(fake.read("workspaces/w-shared01")!.linkSessions).toMatchObject({ [SID]: { uid: BOB.uid } });

    // The attempt started from one email is the same person's from the other.
    as(BOB);
    mockRequest.mockResolvedValueOnce(session("connected"));
    expect((await get(["link-sessions", SID])).status).toBe(200);
    expect(fake.read("workspaces/w-shared01")!.lineLinkedBy).toMatchObject({ sales: { uid: BOB.uid } });
    expect(JSON.stringify(fake.read("workspaces/w-shared01"))).not.toContain("uid-bob-second");
  });

  it("forgets all of a deleted line's pairing metadata while preserving other lines", async () => {
    const { recordDeleted } = await import("@/src/lib/line-registry");
    const OTHER = "22222222-2222-3333-4444-555555555555";
    fake.put("workspaces/w-shared01", { ownerUid: OWNER.uid,
      lineLinkedBy: { sales: { uid: BOB.uid, name: "Bob" }, other: { uid: OWNER.uid, name: "Olive" } },
      linkSessions: { [SID]: { uid: BOB.uid, name: "Bob", accountId: "sales", expiresAt: Date.now() + 60_000 },
        [OTHER]: { uid: OWNER.uid, name: "Olive", accountId: "other", expiresAt: Date.now() + 60_000 } } });
    await recordDeleted(OWNER, workspace(), "sales");
    expect(fake.read("workspaces/w-shared01")!.lineLinkedBy).toEqual({ other: { uid: OWNER.uid, name: "Olive" } });
    expect(Object.keys(fake.read("workspaces/w-shared01")!.linkSessions as object)).toEqual([OTHER]);
  });

  it("treats an attempt nobody recorded as the owner's", async () => {
    as(OWNER);
    mockRequest.mockResolvedValueOnce(session());
    expect((await get(["link-sessions", SID])).status).toBe(200);
    as(BOB);
    expect((await get(["link-sessions", SID])).status).toBe(403);
  });

  it("still links when the registry cannot record it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    as(OWNER);
    fake.fail(true);
    mockRequest.mockResolvedValueOnce(session());
    expect((await post([], { id: "sales" })).status).toBe(200);
    fake.fail(false);
  });
});

it("reads an unrecorded workspace's lines as nobody's", () => {
  expect(parseLineRegistry(undefined, undefined)).toEqual({ linkedBy: {}, sessions: {} });
  expect(parseLineRegistry({ __proto__: { uid: "x" }, sales: { uid: 3 } }, { "not-a-uuid": { uid: "x" } })).toEqual({ linkedBy: {}, sessions: {} });
});

it('rechecks creator ownership before every unchanged response', async () => {
  as(BOB);
  mockRequest.mockResolvedValueOnce(session());
  await post([], { id: 'sales' });
  const etag = `"pairing-${'a'.repeat(64)}"`;
  mockSessionRead.mockResolvedValue({ session: null, etag });
  const read = () => GET(new Request('http://localhost:3000/api/accounts', { headers: { 'if-none-match': etag } }), context(['link-sessions', SID]));
  const unchanged = await read();
  expect(unchanged.status).toBe(304);
  expect(await unchanged.text()).toBe('');
  expect(unchanged.headers.get('etag')).toBe(etag);
  expect(unchanged.headers.get('cache-control')).toBe('private, no-store');
  expect(mockSessionRead).toHaveBeenCalledWith(SID, etag);
  mockSessionRead.mockClear();
  as(OWNER);
  expect((await read()).status).toBe(403);
  expect(mockSessionRead).not.toHaveBeenCalled();
});
