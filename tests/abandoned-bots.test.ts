import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firestoreFake } from "./fixtures/firestore";
import { CAP_MS, IDLE_MS, SEEN_EVERY_MS, abandonment, activated, shouldNoteActivity } from "@/src/domains/abandoned-bot";

/**
 * Taking back the bots of workspaces that never finished setting up. What these
 * pin is what costs money or a customer if it is wrong: a bot left running for
 * someone who walked away is billed for ever, and a bot taken from someone who
 * set up -- or is still here -- loses them their WhatsApp session. So: only a
 * console-built bot is ever a candidate, never one that has activated by any
 * road, never while someone is around, and what goes is the bot and its data,
 * never the account.
 */

const fake = firestoreFake();
vi.mock("@/src/lib/firebase-admin", () => ({ firestoreAdmin: () => fake.db }));

const config = vi.hoisted(() => ({ railway: { templateServiceId: "svc-template" } as Record<string, unknown> | null }));
vi.mock("@/src/config", async (original) => {
  const actual = await original<typeof import("@/src/config")>();
  return Object.defineProperty({ ...actual }, "RAILWAY_PROVISIONING", { get: () => config.railway, enumerable: true });
});

type Volume = { volumeId: string; serviceId: string | null; pendingDeletion: boolean };
const railway = vi.hoisted(() => ({
  services: [] as { id: string; name: string }[],
  volumes: [] as Volume[],
  failDeleteService: false,
}));
vi.mock("@/src/lib/railway-bot", () => ({
  serviceName: (id: string) => `bot-${id}`,
  listServices: vi.fn(async () => railway.services.map((s) => ({ ...s }))),
  listVolumeInstances: vi.fn(async () => railway.volumes.map((v) => ({ ...v }))),
  deleteService: vi.fn(async (id: string) => {
    if (railway.failDeleteService) throw new Error("railway down");
    railway.services = railway.services.filter((s) => s.id !== id);
    for (const volume of railway.volumes) if (volume.serviceId === id) volume.serviceId = null;
  }),
  deleteVolume: vi.fn(async (id: string) => {
    for (const volume of railway.volumes) if (volume.volumeId === id) volume.pendingDeletion = true;
  }),
}));

const pictures = vi.hoisted(() => ({ deleteWorkspacePictures: vi.fn(async () => 0) }));
vi.mock("@/src/lib/workspace-pictures", () => pictures);

const bot = vi.hoisted(() => ({ connectedAccounts: vi.fn(async (): Promise<string[]> => []) }));
vi.mock("@/src/lib/account-client", () => bot);

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;

/** A workspace whose bot this console built, started `startedAgo` ago. */
function workspace(id: string, fields: Record<string, unknown> = {}, startedAgo = 60 * MIN) {
  railway.services.push({ id: `svc-${id}`, name: `bot-${id}` });
  railway.volumes.push({ volumeId: `vol-${id}`, serviceId: `svc-${id}`, pendingDeletion: false });
  fake.put(`workspaces/${id}`, {
    name: "Someone's workspace", ownerUid: `uid-${id}`, createdAt: "created",
    bot: { baseUrl: `https://bot-${id}.example` },
    onboarding: { status: "pending", at: "x" },
    members: { "uid-member": { email: "m@example.com", role: "member" } },
    release: { image: "ghcr.io/x/genaebot:abc", settingsGeneration: 0 },
    lineLinkedBy: { line1: { uid: `uid-${id}`, name: "Someone" } },
    provisioning: {
      stage: "connecting", outcome: "ready", startedAt: ago(startedAgo), updatedAt: ago(startedAgo - MIN),
      readyAt: ago(startedAgo - MIN), attempt: 1,
      railway: { serviceId: `svc-${id}`, volumeId: `vol-${id}`, domain: `bot-${id}.example` },
    },
    ...fields,
  });
  fake.put(`workspaces/${id}/settings/defaults`, { timezone: "Africa/Harare" });
}

const sweep = async (options: { now?: number; perCall?: number } = {}) =>
  (await import("@/src/lib/abandoned-bots")).sweepAbandonedBots({ now: NOW, ...options });

beforeEach(() => {
  fake.reset();
  config.railway = { templateServiceId: "svc-template" };
  railway.services = [{ id: "svc-template", name: "gateway" }];
  railway.volumes = [{ volumeId: "vol-template", serviceId: "svc-template", pendingDeletion: false }];
  railway.failDeleteService = false;
  pictures.deleteWorkspacePictures.mockClear();
  bot.connectedAccounts.mockReset().mockResolvedValue([]);
  vi.stubEnv("BOT_TOKEN_SECRET", "s".repeat(48));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe("the rules", () => {
  const run = (startedAgo: number) => ({ stage: "connecting", outcome: "ready", startedAt: ago(startedAgo),
    updatedAt: ago(startedAgo), attempt: 1, railway: {} });

  it("takes a bot back after IDLE_MS without a request, measured from the later of the start and the last visit", () => {
    expect(abandonment({ onboarding: { status: "pending" }, provisioning: run(IDLE_MS) }, NOW)).toBe("idle");
    expect(abandonment({ onboarding: { status: "pending" }, provisioning: run(IDLE_MS - MIN) }, NOW)).toBeNull();
    expect(abandonment({ provisioning: run(2 * IDLE_MS), lastSeenAt: ago(IDLE_MS - MIN) }, NOW)).toBeNull();
    expect(abandonment({ provisioning: run(2 * IDLE_MS), lastSeenAt: ago(IDLE_MS) }, NOW)).toBe("idle");
  });

  it("takes it back at CAP_MS whoever is still there", () => {
    expect(abandonment({ provisioning: run(CAP_MS), lastSeenAt: ago(MIN) }, NOW)).toBe("cap");
  });

  it("never takes an activated bot, nor one this console did not build", () => {
    expect(abandonment({ onboarding: { status: "done" }, provisioning: run(CAP_MS * 2) }, NOW)).toBeNull();
    expect(abandonment({ activatedAt: ago(MIN), provisioning: run(CAP_MS * 2) }, NOW)).toBeNull();
    expect(abandonment({ onboarding: { status: "pending" }, bot: { baseUrl: "https://x" } } as never, NOW)).toBeNull();
    expect(activated({ onboarding: { status: "skipped" } })).toBe(false);
  });

  it("asks for a visit to be written down only for a bot on trial, and not more often than SEEN_EVERY_MS", () => {
    expect(shouldNoteActivity({ provisioning: run(MIN) }, NOW)).toBe(true);
    expect(shouldNoteActivity({ provisioning: run(MIN), lastSeenAt: ago(SEEN_EVERY_MS - 1000) }, NOW)).toBe(false);
    expect(shouldNoteActivity({ provisioning: run(MIN), lastSeenAt: ago(SEEN_EVERY_MS) }, NOW)).toBe(true);
    expect(shouldNoteActivity({ provisioning: run(MIN), onboarding: { status: "done" } }, NOW)).toBe(false);
    expect(shouldNoteActivity({ onboarding: { status: "pending" } }, NOW)).toBe(false);
  });
});

describe("sweeping", () => {
  it("takes back an idle workspace's bot, its data and its pictures, and starts its onboarding again", async () => {
    workspace("wgone001", { lastSeenAt: ago(IDLE_MS + MIN) });
    const summary = await sweep();

    expect(summary.removed).toEqual([{ workspace: "wgone001", reason: "idle", services: ["svc-wgone001"], volumes: ["vol-wgone001"] }]);
    expect(railway.services.map((s) => s.id)).toEqual(["svc-template"]);
    expect(railway.volumes.find((v) => v.volumeId === "vol-wgone001")?.pendingDeletion).toBe(true);
    expect(railway.volumes.find((v) => v.volumeId === "vol-template")?.pendingDeletion).toBe(false);
    expect(pictures.deleteWorkspacePictures).toHaveBeenCalledWith("wgone001");
    expect(fake.has("workspaces/wgone001/settings/defaults")).toBe(false);

    const after = fake.read("workspaces/wgone001")!;
    expect(after).toEqual({
      name: "Someone's workspace", ownerUid: "uid-wgone001", createdAt: "created",
      members: { "uid-member": { email: "m@example.com", role: "member" } },
      bot: null,
      onboarding: { status: "pending", at: new Date(NOW).toISOString(), botRemovedAt: new Date(NOW).toISOString() },
    });
  });

  it("puts a skipped workspace back into the wizard too", async () => {
    workspace("wskipped1", { onboarding: { status: "skipped", at: "x" } });
    expect((await sweep()).removed.map((r) => r.workspace)).toEqual(["wskipped1"]);
    expect(fake.read("workspaces/wskipped1")!.onboarding).toMatchObject({ status: "pending" });
  });

  it("takes back the bot of a run that never finished, from the ids its record kept", async () => {
    workspace("wstuck001", {
      bot: null,
      provisioning: { stage: "starting", outcome: "running", startedAt: ago(IDLE_MS + 5 * MIN), updatedAt: ago(IDLE_MS + 4 * MIN),
        attempt: 1, railway: { serviceId: "svc-wstuck001", volumeId: "vol-wstuck001" } },
    });
    expect((await sweep()).removed).toEqual([{ workspace: "wstuck001", reason: "idle", services: ["svc-wstuck001"], volumes: ["vol-wstuck001"] }]);
  });

  it("clears a run that failed before building anything, without telling anyone a bot was removed", async () => {
    fake.put("workspaces/wfailed01", {
      ownerUid: "u", bot: null, onboarding: { status: "skipped", at: "x" },
      provisioning: { stage: "reserving", outcome: "failed", startedAt: ago(IDLE_MS + MIN), updatedAt: ago(IDLE_MS + MIN),
        attempt: 1, detail: "Railway refused.", railway: {} },
    });
    expect((await sweep()).removed).toEqual([{ workspace: "wfailed01", reason: "idle", services: [], volumes: [] }]);
    const after = fake.read("workspaces/wfailed01")!;
    expect(after.provisioning).toBeUndefined();
    expect(after.onboarding).toEqual({ status: "pending", at: new Date(NOW).toISOString() });
  });

  it("leaves someone who is still here alone", async () => {
    workspace("where0001", { lastSeenAt: ago(IDLE_MS - MIN) });
    const summary = await sweep();
    expect(summary).toMatchObject({ checked: 1, removed: [], waiting: [] });
    expect(railway.services.some((s) => s.id === "svc-where0001")).toBe(true);
    expect(fake.read("workspaces/where0001")!.provisioning).toBeDefined();
  });

  it("takes it back after a day however recently someone was here", async () => {
    workspace("wopentab1", { lastSeenAt: ago(MIN) }, CAP_MS + MIN);
    expect((await sweep()).removed.map((r) => [r.workspace, r.reason])).toEqual([["wopentab1", "cap"]]);
  });

  it("never looks at an activated workspace, nor at a bot connected by hand", async () => {
    workspace("wdone0001", { onboarding: { status: "done", at: "x" } }, CAP_MS * 3);
    workspace("wactive01", { activatedAt: ago(CAP_MS) }, CAP_MS * 3);
    fake.put("workspaces/wbyhand01", { ownerUid: "u", bot: { baseUrl: "https://gateway.example" }, onboarding: { status: "pending" } });
    railway.services.push({ id: "svc-byhand", name: "bot-wbyhand01" });

    const summary = await sweep();
    expect(summary).toMatchObject({ checked: 0, removed: [], activated: [] });
    expect(railway.services).toHaveLength(4);
    expect(bot.connectedAccounts).not.toHaveBeenCalled();
  });

  it("skips subscription-managed records, including invalid records, before legacy cleanup", async () => {
    workspace("wmanaged1", { subscription: { status: "expired" } }, CAP_MS * 3);
    workspace("wmanaged2", { subscription: null }, CAP_MS * 3);
    workspace("wlegacy01", {}, CAP_MS * 3);
    const summary = await sweep();
    expect(summary.checked).toBe(1);
    expect(summary.removed.map((entry) => entry.workspace)).toEqual(["wlegacy01"]);
    expect(fake.has("workspaces/wmanaged1/settings/defaults")).toBe(true);
    expect(fake.has("workspaces/wmanaged2/settings/defaults")).toBe(true);
    expect(railway.services.map((service) => service.id)).toEqual(["svc-template", "svc-wmanaged1", "svc-wmanaged2"]);
    expect(pictures.deleteWorkspacePictures).toHaveBeenCalledTimes(1);
  });

  it("keeps for good a workspace that set up from the pages: a campaign and a connected line", async () => {
    workspace("wpages001", { onboarding: { status: "skipped", at: "x" } });
    fake.put("workspaces/wpages001/campaigns/spring", { name: "Spring" });
    bot.connectedAccounts.mockResolvedValue(["line1"]);

    const summary = await sweep();
    expect(summary).toMatchObject({ removed: [], activated: ["wpages001"] });
    expect(bot.connectedAccounts).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: "https://bot-wpages001.example", workspaceId: "wpages001" }));
    expect(fake.read("workspaces/wpages001")!.activatedAt).toBe(new Date(NOW).toISOString());
    expect(fake.read("workspaces/wpages001")!.provisioning).toBeDefined();
    // And from then on it is never a candidate again.
    expect((await sweep({ now: NOW + CAP_MS * 10 })).checked).toBe(0);
  });

  it("takes back a bot with a campaign but no connected line", async () => {
    workspace("wnoline01");
    fake.put("workspaces/wnoline01/campaigns/spring", { name: "Spring" });
    expect((await sweep()).removed.map((r) => r.workspace)).toEqual(["wnoline01"]);
    expect(fake.has("workspaces/wnoline01/campaigns/spring")).toBe(false);
  });

  it("keeps a bot with a campaign while it cannot say whether a line is connected", async () => {
    workspace("wunsure01");
    fake.put("workspaces/wunsure01/campaigns/spring", { name: "Spring" });
    bot.connectedAccounts.mockRejectedValue(new Error("unreachable"));
    expect(await sweep()).toMatchObject({ removed: [], waiting: ["wunsure01"] });
    expect(railway.services.some((s) => s.id === "svc-wunsure01")).toBe(true);
  });

  it("waits while a provisioning step holds its lease, or an account deletion is under way", async () => {
    workspace("wleased01", {
      provisioning: { stage: "starting", outcome: "running", startedAt: ago(IDLE_MS * 2), updatedAt: ago(1000), attempt: 1,
        railway: { serviceId: "svc-wleased01" }, lease: { holder: "h", until: new Date(NOW + 30_000).toISOString() } },
    });
    workspace("wdeleting", { deletingAt: ago(MIN) });
    const summary = await sweep({ perCall: 5 });
    expect(summary.removed).toEqual([]);
    expect(summary.waiting.sort()).toEqual(["wdeleting", "wleased01"]);
  });

  it("takes back one bot a call, and leaves the rest for the next", async () => {
    workspace("wfirst001");
    workspace("wsecond01");
    const first = await sweep();
    expect(first.removed.map((r) => r.workspace)).toEqual(["wfirst001"]);
    expect(first.waiting).toEqual(["wsecond01"]);
    expect((await sweep()).removed.map((r) => r.workspace)).toEqual(["wsecond01"]);
  });

  it("keeps the record when Railway refuses, and finishes once the fence has expired", async () => {
    workspace("wretry001");
    railway.failDeleteService = true;
    const failed = await sweep();
    expect(failed.failed.map((f) => f.workspace)).toEqual(["wretry001"]);
    expect(fake.read("workspaces/wretry001")!.provisioning).toBeDefined();
    expect(fake.read("workspaces/wretry001")!.deletingAt).toBe(new Date(NOW).toISOString());

    railway.failDeleteService = false;
    expect((await sweep({ now: NOW + MIN })).waiting).toEqual(["wretry001"]);
    const later = await sweep({ now: NOW + 11 * MIN });
    expect(later.removed.map((r) => r.workspace)).toEqual(["wretry001"]);
    expect(fake.read("workspaces/wretry001")!.bot).toBeNull();
  });
});

describe("the fence", () => {
  it("keeps the bot of someone who came back after the sweep read the workspace", async () => {
    workspace("wcameback", { lastSeenAt: ago(IDLE_MS + MIN) });
    const { beginAbandonment } = await import("@/src/lib/provision-run");
    // The sweep read it as idle; by the time the fence goes up, they are back.
    fake.put("workspaces/wcameback", { ...fake.read("workspaces/wcameback"), lastSeenAt: ago(0) });
    expect(await beginAbandonment("wcameback", (fresh) => abandonment(fresh, NOW) !== null, NOW))
      .toEqual({ kind: "skip", reason: "kept" });
    expect(fake.read("workspaces/wcameback")!.deletingAt).toBeUndefined();
  });
});

describe("writing down a visit", () => {
  const target = (fields: Record<string, unknown>) => ({
    id: "wvisit001", name: "W", ownerUid: "u", bot: null, onboarding: "pending" as const, ...fields,
  });

  it("writes lastSeenAt for a bot on trial, once per SEEN_EVERY_MS on this instance", async () => {
    const { noteActivity, forgetNotedActivity } = await import("@/src/lib/workspace");
    forgetNotedActivity();
    fake.put("workspaces/wvisit001", { ownerUid: "u" });
    await noteActivity(target({ noteActivity: true }), NOW);
    expect(fake.read("workspaces/wvisit001")!.lastSeenAt).toBe(new Date(NOW).toISOString());
    const writes = fake.counts().writes;
    await noteActivity(target({ noteActivity: true }), NOW + SEEN_EVERY_MS - 1);
    expect(fake.counts().writes).toBe(writes);
    await noteActivity(target({ noteActivity: true }), NOW + SEEN_EVERY_MS);
    expect(fake.read("workspaces/wvisit001")!.lastSeenAt).toBe(new Date(NOW + SEEN_EVERY_MS).toISOString());
  });

  it("writes nothing for a workspace that does not need it, and never fails the request", async () => {
    const { noteActivity, forgetNotedActivity } = await import("@/src/lib/workspace");
    forgetNotedActivity();
    await noteActivity(target({ noteActivity: false }), NOW);
    expect(fake.counts().writes).toBe(0);
    fake.fail(true);
    await expect(noteActivity(target({ noteActivity: true }), NOW)).resolves.toBeUndefined();
  });
});
