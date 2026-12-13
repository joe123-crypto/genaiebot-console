import { beforeEach, describe, expect, it, vi } from "vitest";
import { firestoreFake } from "./fixtures/firestore";
import { TEST_OPERATOR } from "./auth-fixture";

vi.unmock("@/src/lib/workspace");
vi.mock("@/src/config", async (original) => ({
  ...await original<typeof import("@/src/config")>(),
  BOT_SOURCE: "remote", BOT_PROVISIONING: "railway",
}));
const fake = firestoreFake();
vi.mock("@/src/lib/firebase-admin", () => ({ firestoreAdmin: () => fake.db }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => { throw new Error(`REDIRECT ${path}`); },
}));
vi.mock("@/src/lib/account-client", () => ({ connectedAccounts: vi.fn(async () => []) }));
vi.mock("@/src/lib/facebook-client", async (original) => ({ ...await original<typeof import("@/src/lib/facebook-client")>(), facebookRequest: vi.fn(async () => ({ lines: [] })) }));
vi.mock("@/src/lib/telegram-client", async (original) => ({ ...await original<typeof import("@/src/lib/telegram-client")>(), telegramRequest: vi.fn(async () => ({ lines: [] })) }));

const { forgetCachedWorkspaces, getWorkspace, loadWorkspace, requireWorkspace, botTarget, NoBotError } =
  await import("@/src/lib/workspace");
const { requireOnboarding } = await import("@/src/lib/onboarding");
const { GET: provision } = await import("@/app/api/bot/provision/route");

const SHARED = "wk-shared1";
const HOME = "wk-home001";
const userPath = `consoleUsers/${TEST_OPERATOR.uid}`;

beforeEach(() => {
  fake.reset();
  forgetCachedWorkspaces();
  fake.put(userPath, {
    workspaceId: SHARED, previousWorkspaceId: HOME,
    joined: { workspaceId: SHARED, onboarding: { status: "done" } },
  });
  fake.put(`workspaces/${SHARED}`, {
    ownerUid: "owner", bot: { baseUrl: "https://shared-bot.example" }, onboarding: { status: "done" },
    members: { [TEST_OPERATOR.uid]: { role: "member" } },
  });
  fake.put(`workspaces/${HOME}`, {
    ownerUid: TEST_OPERATOR.uid, bot: null, onboarding: { status: "pending" },
  });
});

/** Another server's committed change must not need to evict this process's cache. */
function removeFromShared() {
  fake.put(`workspaces/${SHARED}`, { ...fake.read(`workspaces/${SHARED}`), members: {} });
}

async function expectBotStep(id: string) {
  const response = await provision();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "idle" });
  await expect(requireWorkspace()).rejects.toThrow("REDIRECT /onboarding");
  await expect(requireOnboarding()).rejects.toThrow("REDIRECT /onboarding/bot");
  await expect(requireOnboarding("bot")).resolves.toMatchObject({ workspace: { id, bot: null } });
  await expect(requireOnboarding("whatsapp")).rejects.toThrow("REDIRECT /onboarding/bot");
  await expect(botTarget()).rejects.toBeInstanceOf(NoBotError);
}

describe("workspace transitions with an old workspace still cached", () => {
  it.each(["restored", "new"])("immediately uses the %s home after leaving on another server", async (kind) => {
    expect((await getWorkspace())!.id).toBe(SHARED);
    const id = kind === "restored" ? HOME : "wk-newhome1";
    if (kind === "new") fake.put(`workspaces/${id}`, {
      ownerUid: TEST_OPERATOR.uid, bot: null, onboarding: { status: "pending" },
    });
    removeFromShared();
    fake.put(userPath, { workspaceId: id, joined: null, previousWorkspaceId: null });
    expect((await loadWorkspace(TEST_OPERATOR)).id).toBe(SHARED);

    // The first request after leaving is the provisioning poll: it must not
    // announce the old bot as ready and bounce back from the WhatsApp step.
    await expectBotStep(id);
    expect((await getWorkspace())!.id).toBe(id);

    // Once this home's own bot connects, its next step really can open.
    fake.put(`workspaces/${id}`, { ...fake.read(`workspaces/${id}`), bot: { baseUrl: "https://home-bot.example" } });
    expect(await (await provision()).json()).toMatchObject({ status: "ready" });
    await expect(requireOnboarding("whatsapp")).resolves.toMatchObject({ workspace: { id } });
  });

  it.each([true, false])("re-homes a removed member despite the cached membership (previous home: %s)", async (previous) => {
    if (!previous) fake.put(userPath, { ...fake.read(userPath), previousWorkspaceId: null });
    expect((await getWorkspace())!.id).toBe(SHARED);
    removeFromShared();
    expect((await loadWorkspace(TEST_OPERATOR)).id).toBe(SHARED);

    const response = await provision();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "idle" });
    const home = await getWorkspace();
    expect(home).toMatchObject({ ownerUid: TEST_OPERATOR.uid, bot: null, onboarding: "pending" });
    if (previous) expect(home!.id).toBe(HOME);
    else expect([SHARED, HOME]).not.toContain(home!.id);
    const paths = fake.paths();
    await expectBotStep(home!.id);
    expect(fake.paths()).toEqual(paths);
    expect(fake.read(userPath)).toMatchObject({ workspaceId: home!.id, joined: null, previousWorkspaceId: null });
  });

  it.each(["done", "skipped"] as const)("restores a home with %s setup using its current completion policy", async (status) => {
    expect((await getWorkspace())!.id).toBe(SHARED);
    fake.put(`workspaces/${HOME}`, { ...fake.read(`workspaces/${HOME}`), onboarding: { status } });
    removeFromShared();
    fake.put(userPath, { workspaceId: HOME, joined: null, previousWorkspaceId: null });

    if (status === "done") {
      await expect(requireWorkspace()).resolves.toMatchObject({ id: HOME, onboarding: "done" });
      await expect(requireOnboarding("bot")).rejects.toThrow("REDIRECT /");
      expect(await (await provision()).json()).toEqual({ status: "idle" });
    } else {
      await expectBotStep(HOME);
      expect((await getWorkspace())!.onboarding).toBe("pending");
    }
  });
});
