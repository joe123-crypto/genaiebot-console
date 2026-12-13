import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The workspace resolver is the one place a request learns whose data it may
 * see, so these exercise the real module against an in-memory registry: first
 * visits create exactly one workspace, a pointer to someone else's workspace
 * is refused, an unreadable registry shows nothing, and each workspace's bot
 * gets its own derived token.
 */
vi.unmock("@/src/lib/workspace");

type Doc = Record<string, unknown>;
const store = new Map<string, Doc>();

/** Firestore's update: dotted keys reach into maps, and FieldValue.delete() removes. */
function applyUpdate(base: Doc | undefined, fields: Doc): Doc {
  const next: Doc = structuredClone(base ?? {});
  for (const [key, value] of Object.entries(fields)) {
    const parts = key.split(".");
    let target = next;
    for (const part of parts.slice(0, -1)) {
      if (!target[part] || typeof target[part] !== "object") target[part] = {};
      target = target[part] as Doc;
    }
    const last = parts[parts.length - 1];
    if (FieldValue.delete().isEqual(value as never)) delete target[last];
    else target[last] = value;
  }
  return next;
}
let reads = 0;
let failing = false;

function ref(path: string) {
  return {
    path,
    async get() {
      reads++;
      if (failing) throw new Error("registry down");
      const data = store.get(path);
      return { exists: data !== undefined, data: () => data, get: (field: string) => data?.[field] };
    },
    async update(fields: Doc) {
      if (!store.has(path)) throw new Error("no document");
      store.set(path, applyUpdate(store.get(path), fields));
    },
  };
}
const db = {
  collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }),
  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    if (failing) throw new Error("registry down");
    const staged = new Map<string, Doc>();
    const tx = {
      get: (target: ReturnType<typeof ref>) => target.get(),
      create: (target: ReturnType<typeof ref>, data: Doc) => {
        if (store.has(target.path) || staged.has(target.path)) throw new Error("already exists");
        staged.set(target.path, data);
      },
      update: (target: ReturnType<typeof ref>, data: Doc) => {
        if (!store.has(target.path) && !staged.has(target.path)) throw new Error("no document");
        staged.set(target.path, applyUpdate(staged.get(target.path) ?? store.get(target.path), data));
      },
    };
    const result = await fn(tx);
    for (const [path, data] of staged) store.set(path, data);
    return result;
  },
};
import { FieldValue } from "firebase-admin/firestore";
vi.mock("@/src/lib/firebase-admin", () => ({ firestoreAdmin: () => db }));
vi.mock("next/navigation", () => ({ redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }) }));

import { getOperator, requireOperator } from "@/src/lib/auth";
import { connectedAccounts } from "@/src/lib/account-client";
import { requireOnboarding } from "@/src/lib/onboarding";
vi.mock("@/src/lib/account-client", () => ({ connectedAccounts: vi.fn() }));
vi.mock("@/src/lib/facebook-client", async (original) => ({ ...await original<typeof import("@/src/lib/facebook-client")>(), facebookRequest: vi.fn(async () => ({ lines: [] })) }));
vi.mock("@/src/lib/telegram-client", async (original) => ({ ...await original<typeof import("@/src/lib/telegram-client")>(), telegramRequest: vi.fn(async () => ({ lines: [] })) }));
import {
  NoBotError, WorkspaceUnavailableError, botTarget, deriveBotToken, finishOnboarding, forgetCachedWorkspaces,
  getWorkspace, holdOnboardingOpen, loadWorkspace, rehome, requireBot, requireWorkspace,
} from "@/src/lib/workspace";
import { FULL_ACCESS, READ_ACCESS, memberOf } from "@/src/domains/workspace-access";

const SECRET = "s".repeat(40);
const ALICE = { uid: "uid-alice", email: "alice@example.com", name: "Alice" };
const BOB = { uid: "uid-bob", email: "bob@example.com", name: "Bob" };
const as = (operator: typeof ALICE | null) => vi.mocked(getOperator).mockResolvedValue(operator);

beforeEach(() => {
  store.clear(); reads = 0; failing = false;
  forgetCachedWorkspaces();
  vi.stubEnv("BOT_TOKEN_SECRET", SECRET);
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("deriveBotToken", () => {
  it("is stable per workspace, different across workspaces and secrets, and long enough for the bot", () => {
    const token = deriveBotToken("wk-alpha1", SECRET);
    expect(token).toBe(deriveBotToken("wk-alpha1", SECRET));
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(deriveBotToken("wk-beta12", SECRET)).not.toBe(token);
    expect(deriveBotToken("wk-alpha1", "t".repeat(40))).not.toBe(token);
  });

  it("refuses without a strong secret or with a malformed id", () => {
    expect(() => deriveBotToken("wk-alpha1", "")).toThrow(WorkspaceUnavailableError);
    expect(() => deriveBotToken("wk-alpha1", "short")).toThrow(WorkspaceUnavailableError);
    expect(() => deriveBotToken("../x", SECRET)).toThrow(WorkspaceUnavailableError);
  });
});

describe("getWorkspace", () => {
  it("creates one workspace on a first visit, owned by the user, with no bot", async () => {
    as(ALICE);
    const workspace = await getWorkspace();
    expect(workspace).toMatchObject({ ownerUid: ALICE.uid, bot: null });
    expect(workspace!.id).toMatch(/^[A-Za-z0-9_-]{6,40}$/);
    expect(store.get(`consoleUsers/${ALICE.uid}`)).toMatchObject({ email: ALICE.email, workspaceId: workspace!.id });
    expect(store.get(`workspaces/${workspace!.id}`)).toMatchObject({ ownerUid: ALICE.uid, bot: null });
    forgetCachedWorkspaces();
    expect((await getWorkspace())!.id).toBe(workspace!.id);
    expect([...store.keys()].filter((key) => key.startsWith("workspaces/"))).toHaveLength(1);
  });

  it("returns the existing workspace a migration registered, never a new empty one", async () => {
    store.set(`consoleUsers/${ALICE.uid}`, { email: ALICE.email, workspaceId: "wk-alice1" });
    store.set("workspaces/wk-alice1", { name: "Alice's", ownerUid: ALICE.uid, bot: { baseUrl: "https://alice-bot.example" } });
    as(ALICE);
    expect(await getWorkspace()).toEqual({ id: "wk-alice1", name: "Alice's", ownerUid: ALICE.uid,
                                           bot: { baseUrl: "https://alice-bot.example" }, onboarding: "done",
                                           createdAt: null, members: [], lines: { linkedBy: {}, sessions: {} },
                                           noteActivity: false, botRemovedAt: null });
    expect([...store.keys()].filter((key) => key.startsWith("workspaces/"))).toEqual(["workspaces/wk-alice1"]);
  });

  it("gives two users two workspaces", async () => {
    as(ALICE); const alice = await getWorkspace();
    as(BOB); const bob = await getWorkspace();
    expect(alice!.id).not.toBe(bob!.id);
    expect(bob!.ownerUid).toBe(BOB.uid);
  });

  it("refuses a pointer to someone else's workspace", async () => {
    store.set("workspaces/wk-alice1", { ownerUid: ALICE.uid, bot: { baseUrl: "https://alice-bot.example" } });
    store.set(`consoleUsers/${BOB.uid}`, { email: BOB.email, workspaceId: "wk-alice1" });
    as(BOB);
    await expect(getWorkspace()).rejects.toBeInstanceOf(WorkspaceUnavailableError);
  });

  it("shows nothing when the registry cannot be read", async () => {
    failing = true;
    as(ALICE);
    await expect(getWorkspace()).rejects.toBeInstanceOf(WorkspaceUnavailableError);
  });

  it.each(["http://bot.example", "https://bot.example/internal", "https://user:pw@bot.example", "not a url"])(
    "refuses an unusable bot address %s rather than treating it as no bot", async (baseUrl) => {
      store.set(`consoleUsers/${ALICE.uid}`, { workspaceId: "wk-alice1" });
      store.set("workspaces/wk-alice1", { ownerUid: ALICE.uid, bot: { baseUrl } });
      as(ALICE);
      await expect(getWorkspace()).rejects.toBeInstanceOf(WorkspaceUnavailableError);
    });

  it("lets explicit cached loads reuse the registry read within the cache window", async () => {
    await loadWorkspace(ALICE);
    const after = reads;
    await loadWorkspace(ALICE);
    expect(reads).toBe(after);
  });

  it("never reads or writes another app's users collection", async () => {
    // agent_genaie shares the project and its uids, and keeps profiles here.
    store.set(`users/${ALICE.uid}`, { onboarding: "complete", plan: "pro" });
    as(ALICE);
    const workspace = await getWorkspace();
    expect(workspace!.ownerUid).toBe(ALICE.uid);
    expect(store.get(`users/${ALICE.uid}`)).toEqual({ onboarding: "complete", plan: "pro" });
    expect(store.get(`consoleUsers/${ALICE.uid}`)).toMatchObject({ workspaceId: workspace!.id });
  });

  it("is null when nobody is signed in, and creates nothing", async () => {
    as(null);
    expect(await getWorkspace()).toBeNull();
    expect(store.size).toBe(0);
  });
});

describe("botTarget and requireBot", () => {
  it("has no bot to offer a new workspace: no address, no token", async () => {
    as(ALICE);
    await expect(botTarget()).rejects.toBeInstanceOf(NoBotError);
    await expect(botTarget()).rejects.toMatchObject({ status: 409 });
    await expect(requireBot()).rejects.toThrow("REDIRECT /onboarding");
  });

  it("sends each user to their own bot with their own token", async () => {
    store.set(`consoleUsers/${ALICE.uid}`, { workspaceId: "wk-alice1" });
    store.set("workspaces/wk-alice1", { ownerUid: ALICE.uid, bot: { baseUrl: "https://alice-bot.example/" } });
    store.set(`consoleUsers/${BOB.uid}`, { workspaceId: "wk-bobbb1" });
    store.set("workspaces/wk-bobbb1", { ownerUid: BOB.uid, bot: { baseUrl: "https://bob-bot.example" } });
    as(ALICE); const alice = await botTarget();
    as(BOB); const bob = await botTarget();
    expect(alice).toEqual({ baseUrl: "https://alice-bot.example", token: deriveBotToken("wk-alice1", SECRET), workspaceId: "wk-alice1" });
    expect(bob).toEqual({ baseUrl: "https://bob-bot.example", token: deriveBotToken("wk-bobbb1", SECRET), workspaceId: "wk-bobbb1" });
  });

  it("fails closed without the token secret", async () => {
    vi.stubEnv("BOT_TOKEN_SECRET", "");
    store.set(`consoleUsers/${ALICE.uid}`, { workspaceId: "wk-alice1" });
    store.set("workspaces/wk-alice1", { ownerUid: ALICE.uid, bot: { baseUrl: "https://alice-bot.example" } });
    as(ALICE);
    await expect(botTarget()).rejects.toBeInstanceOf(WorkspaceUnavailableError);
  });

  it("sends a signed-out request nowhere", async () => {
    as(null);
    await expect(botTarget()).rejects.toMatchObject({ status: 401 });
    await expect(requireBot()).rejects.toThrow("REDIRECT /login");
  });
});

describe("onboarding", () => {
  const alice = (fields: Doc) => {
    store.set(`consoleUsers/${ALICE.uid}`, { workspaceId: "wk-alice1" });
    store.set("workspaces/wk-alice1", { ownerUid: ALICE.uid, bot: null, ...fields });
    as(ALICE);
  };

  it("starts a new workspace in onboarding, and sends every page to the wizard", async () => {
    as(ALICE);
    const workspace = await getWorkspace();
    expect(workspace!.onboarding).toBe("pending");
    expect(store.get(`workspaces/${workspace!.id}`)).toMatchObject({ onboarding: { status: "pending" } });
    await expect(requireWorkspace()).rejects.toThrow("REDIRECT /onboarding");
    await expect(requireBot()).rejects.toThrow("REDIRECT /onboarding");
  });

  it("leaves a workspace set up before onboarding existed alone, and gives one without a bot the wizard", async () => {
    alice({ bot: { baseUrl: "https://alice-bot.example" } });
    expect((await getWorkspace())!.onboarding).toBe("done");
    forgetCachedWorkspaces();
    alice({});
    expect((await getWorkspace())!.onboarding).toBe("pending");
  });

  it.each([null, { baseUrl: "https://alice-bot.example" }])("requires a previously skipped workspace to finish setup (bot: %j)", async (bot) => {
    alice({ bot, onboarding: { status: "skipped" } });
    expect((await getWorkspace())!.onboarding).toBe("pending");
    vi.mocked(requireOperator).mockResolvedValue(ALICE);
    vi.mocked(connectedAccounts).mockResolvedValue([]);
    await expect(requireOnboarding()).rejects.toThrow(`REDIRECT /onboarding/${bot ? "channels" : "bot"}`);
    await expect(requireWorkspace()).rejects.toThrow("REDIRECT /onboarding");
    await expect(requireBot()).rejects.toThrow("REDIRECT /onboarding");
    // Reading a historical skip needs no migration write.
    expect(store.get("workspaces/wk-alice1")).toMatchObject({ onboarding: { status: "skipped" } });
  });

  it("resumes a historical skip at campaign creation when a line is already connected", async () => {
    alice({ bot: { baseUrl: "https://alice-bot.example" }, onboarding: { status: "skipped" } });
    vi.mocked(requireOperator).mockResolvedValue(ALICE);
    vi.mocked(connectedAccounts).mockResolvedValue(["default"]);
    await expect(requireOnboarding()).rejects.toThrow("REDIRECT /onboarding/campaign");
  });

  it.each(["pending", "skipped"])("completes %s setup once and immediately restores console access", async (status) => {
    alice({ onboarding: { status } });
    await getWorkspace();
    await finishOnboarding();
    expect(store.get("workspaces/wk-alice1")).toMatchObject({
      onboarding: { status: "done" }, activatedAt: expect.any(String),
    });
    await expect(requireWorkspace()).resolves.toMatchObject({ onboarding: "done" });
    const completed = store.get("workspaces/wk-alice1");
    await finishOnboarding();
    expect(store.get("workspaces/wk-alice1")).toEqual(completed);
    forgetCachedWorkspaces();
    await expect(requireWorkspace()).resolves.toMatchObject({ onboarding: "done" });
  });

  it("writes down an unstored pending before the bot is made, and nothing when a status is stored", async () => {
    alice({});
    await holdOnboardingOpen((await getWorkspace())!);
    expect(store.get("workspaces/wk-alice1")).toMatchObject({ onboarding: { status: "pending" } });
    forgetCachedWorkspaces();
    alice({ onboarding: { status: "skipped" } });
    await holdOnboardingOpen((await getWorkspace())!);
    expect(store.get("workspaces/wk-alice1")).toMatchObject({ onboarding: { status: "skipped" } });
  });
});

describe("members", () => {
  const CAROL = { uid: "uid-carol", email: "carol@example.com", name: "Carol" };
  const aliceWorkspace = (members: Doc = {}) => {
    store.set(`consoleUsers/${ALICE.uid}`, { workspaceId: "wk-alice1" });
    store.set("workspaces/wk-alice1", { ownerUid: ALICE.uid, bot: { baseUrl: "https://alice-bot.example" }, members });
  };
  const bobJoined = (fields: Doc = {}) =>
    store.set(`consoleUsers/${BOB.uid}`, { workspaceId: "wk-alice1", joined: { workspaceId: "wk-alice1" }, ...fields });

  it("lets a member into the workspace they were added to, with their own access", async () => {
    aliceWorkspace({ [BOB.uid]: { role: "member", email: BOB.email, name: BOB.name, access: READ_ACCESS } });
    bobJoined();
    as(BOB);
    const workspace = await getWorkspace();
    expect(workspace!.id).toBe("wk-alice1");
    expect(memberOf(workspace!, BOB.uid)).toEqual({ role: "member", access: READ_ACCESS });
    expect(memberOf(workspace!, ALICE.uid)?.role).toBe("owner");
    // Both reach the same bot with the same derived token.
    expect((await botTarget()).token).toBe(deriveBotToken("wk-alice1", SECRET));
  });

  it.each(["member", "admin"])("onboards an invited %s even when the workspace setup is done", async (role) => {
    aliceWorkspace({ [BOB.uid]: { role, access: READ_ACCESS } });
    bobJoined(); as(BOB);
    expect((await getWorkspace())!.memberOnboarding).toBe("pending");
    await expect(requireWorkspace()).rejects.toThrow("REDIRECT /onboarding");
    await finishOnboarding();
    expect((await getWorkspace())!.memberOnboarding).toBe("done");
    expect(store.get(`consoleUsers/${BOB.uid}`)).toMatchObject({ joined: { workspaceId: "wk-alice1", onboarding: { status: "done" } } });
    expect(store.get("workspaces/wk-alice1")!.onboarding).toBeUndefined();
    await expect(requireWorkspace()).resolves.toMatchObject({ memberOnboarding: "done" });
  });

  it.each([false, true])("resumes an invited member's skipped setup using their own connected lines (connected: %s)", async (connected) => {
    aliceWorkspace({ [BOB.uid]: { role: "member", access: FULL_ACCESS } });
    store.set("workspaces/wk-alice1", { ...store.get("workspaces/wk-alice1"), lineLinkedBy: {
      default: { uid: ALICE.uid, name: ALICE.name }, sales: { uid: BOB.uid, name: BOB.name },
    } });
    bobJoined({ joined: { workspaceId: "wk-alice1", onboarding: { status: "skipped" } } }); as(BOB);
    vi.mocked(requireOperator).mockResolvedValue(BOB);
    vi.mocked(connectedAccounts).mockResolvedValue(connected ? ["default", "sales"] : ["default"]);
    await expect(requireOnboarding()).rejects.toThrow(`REDIRECT /onboarding/${connected ? "campaign" : "channels"}`);
  });

  it("resumes a member's historical skip and completes only their setup, keeping access and the owner's pending setup", async () => {
    aliceWorkspace({ [BOB.uid]: { role: "member", access: READ_ACCESS }, [CAROL.uid]: { role: "member", access: READ_ACCESS } });
    store.set("workspaces/wk-alice1", { ...store.get("workspaces/wk-alice1"), onboarding: { status: "pending" } });
    bobJoined({ joined: { workspaceId: "wk-alice1", onboarding: { status: "skipped" } } }); as(BOB);
    expect((await getWorkspace())!.memberOnboarding).toBe("pending");
    await expect(requireWorkspace()).rejects.toThrow("REDIRECT /onboarding");
    await finishOnboarding();
    await expect(requireWorkspace()).resolves.toMatchObject({ memberOnboarding: "done", onboarding: "pending" });
    expect(store.get(`consoleUsers/${BOB.uid}`)).toMatchObject({ joined: { onboarding: { status: "done" } } });
    expect(store.get("workspaces/wk-alice1")).toMatchObject({ onboarding: { status: "pending" }, members: {
      [BOB.uid]: { role: "member", access: READ_ACCESS }, [CAROL.uid]: { role: "member", access: READ_ACCESS },
    } });
  });

  it("still refuses, and never moves, a pointer that was not made by joining", async () => {
    aliceWorkspace();
    store.set(`consoleUsers/${BOB.uid}`, { workspaceId: "wk-alice1" });
    as(BOB);
    await expect(getWorkspace()).rejects.toBeInstanceOf(WorkspaceUnavailableError);
    expect(store.get(`consoleUsers/${BOB.uid}`)).toEqual({ workspaceId: "wk-alice1" });
    expect([...store.keys()].filter((key) => key.startsWith("workspaces/"))).toEqual(["workspaces/wk-alice1"]);
  });

  it("sends someone who was removed back to the workspace they left", async () => {
    aliceWorkspace();
    store.set("workspaces/wk-bobbb1", { ownerUid: BOB.uid, bot: null, onboarding: { status: "skipped" } });
    bobJoined({ previousWorkspaceId: "wk-bobbb1" });
    as(BOB);
    expect((await getWorkspace())!.id).toBe("wk-bobbb1");
    expect(store.get(`consoleUsers/${BOB.uid}`)).toMatchObject({ workspaceId: "wk-bobbb1", joined: null, previousWorkspaceId: null });
  });

  it("gives someone removed a new empty workspace when they left none behind", async () => {
    aliceWorkspace();
    bobJoined();
    as(BOB);
    const workspace = await getWorkspace();
    expect(workspace).toMatchObject({ ownerUid: BOB.uid, bot: null, onboarding: "pending" });
    expect(workspace!.id).not.toBe("wk-alice1");
    // Asking again finds the same one: exactly one new workspace.
    forgetCachedWorkspaces();
    expect((await getWorkspace())!.id).toBe(workspace!.id);
    expect([...store.keys()].filter((key) => key.startsWith("workspaces/"))).toHaveLength(2);
  });

  it("re-homes a member whose workspace was deleted", async () => {
    bobJoined();
    as(BOB);
    expect((await getWorkspace())!.ownerUid).toBe(BOB.uid);
  });

  it("never returns someone to a workspace they no longer own", async () => {
    aliceWorkspace();
    store.set("workspaces/wk-carol1", { ownerUid: CAROL.uid, bot: null });
    bobJoined({ previousWorkspaceId: "wk-carol1" });
    as(BOB);
    const workspace = await getWorkspace();
    expect(workspace!.id).not.toBe("wk-carol1");
    expect(workspace!.ownerUid).toBe(BOB.uid);
  });

  it("leaves a member who is still in the workspace where they are", async () => {
    aliceWorkspace({ [BOB.uid]: { role: "member" } });
    bobJoined();
    expect(await rehome(BOB)).toBeNull();
    expect(store.get(`consoleUsers/${BOB.uid}`)).toMatchObject({ workspaceId: "wk-alice1" });
  });

  it("takes a leaving member out of the map and home", async () => {
    aliceWorkspace({ [BOB.uid]: { role: "member" }, [CAROL.uid]: { role: "member" } });
    bobJoined();
    const home = await rehome(BOB, { leaving: "wk-alice1" });
    expect(home).not.toBe("wk-alice1");
    expect(Object.keys(store.get("workspaces/wk-alice1")!.members as Doc)).toEqual([CAROL.uid]);
    expect(store.get(`consoleUsers/${BOB.uid}`)).toMatchObject({ workspaceId: home });
  });

  it("never lets the owner leave their own workspace", async () => {
    aliceWorkspace();
    store.set(`consoleUsers/${ALICE.uid}`, { workspaceId: "wk-alice1", joined: { workspaceId: "wk-alice1" } });
    expect(await rehome(ALICE, { leaving: "wk-alice1" })).toBeNull();
  });

  it("reads past the cache when asked to, so a removal is seen at once", async () => {
    aliceWorkspace({ [BOB.uid]: { role: "member" } });
    bobJoined();
    as(BOB);
    expect((await getWorkspace())!.id).toBe("wk-alice1");
    store.set("workspaces/wk-alice1", { ...store.get("workspaces/wk-alice1"), members: {} });
    expect((await loadWorkspace(BOB))!.id).toBe("wk-alice1");
    expect((await loadWorkspace(BOB, { fresh: true }))!.id).not.toBe("wk-alice1");
  });
});
