import { describe, expect, it, vi } from "vitest";
import { botOrigin, checkBot, deriveBotToken as scriptToken } from "@/scripts/workspace-admin.mjs";
import { deriveBotToken } from "@/src/lib/workspace";

/**
 * The admin script derives the token a bot is given; the console derives the
 * token it sends. They are two implementations of one rule, so they are pinned
 * to each other, and `connect-bot` must refuse any bot that is not the one the
 * workspace names.
 */
const SECRET = "x".repeat(48);

describe("workspace-admin", () => {
  it("derives exactly the token the console sends", () => {
    for (const id of ["wk-alice1", "wAbCdEfGhIjKlMnOp", "w_-123456"]) {
      expect(scriptToken(id, SECRET)).toBe(deriveBotToken(id, SECRET));
    }
  });

  it("accepts only a bare https origin (or loopback http)", () => {
    expect(botOrigin("https://gateway.example/")).toBe("https://gateway.example");
    expect(botOrigin("http://127.0.0.1:18790")).toBe("http://127.0.0.1:18790");
    for (const bad of ["http://gateway.example", "https://gateway.example/internal", "https://a:b@gateway.example"]) {
      expect(() => botOrigin(bad)).toThrow();
    }
  });

  it("connects a bot only when it accepts the workspace's token and serves that workspace", async () => {
    const answer = (status: number, body: unknown) =>
      vi.fn(async (_url: string, _init: { headers: Record<string, string> }) => Response.json(body, { status }));
    const serving = answer(200, { writes: { workspace: "wk-alice1", campaignCreation: { keyPrefix: "workspaces/wk-alice1/campaigns/" } } });
    await expect(checkBot("https://bot.example", "wk-alice1", { fetchImpl: serving, secret: SECRET }))
      .resolves.toMatchObject({ workspace: "wk-alice1" });
    expect(serving.mock.calls[0][1].headers.authorization).toBe(`Bearer ${deriveBotToken("wk-alice1", SECRET)}`);

    await expect(checkBot("https://bot.example", "wk-alice1",
      { fetchImpl: answer(200, { writes: { workspace: "wk-bobbb1" } }), secret: SECRET })).rejects.toThrow(/serves workspace wk-bobbb1/);
    await expect(checkBot("https://bot.example", "wk-alice1",
      { fetchImpl: answer(200, { writes: { workspace: null } }), secret: SECRET })).rejects.toThrow(/serves no workspace/);
    await expect(checkBot("https://bot.example", "wk-alice1",
      { fetchImpl: answer(401, { error: "unauthorized" }), secret: SECRET })).rejects.toThrow(/refused this workspace's token/);
  });
});

describe("workspace-admin link", () => {
  it("treats a users document as its own stray pointer only when that is all it holds", async () => {
    const { isStrayPointer } = await import("@/scripts/workspace-admin.mjs");
    expect(isStrayPointer({ email: "a@example.com", workspaceId: "wk-alice1", createdAt: {} }, "wk-alice1")).toBe(true);
    expect(isStrayPointer({ email: "a@example.com", workspaceId: "wk-alice1", createdAt: {}, plan: "pro" }, "wk-alice1")).toBe(false);
    expect(isStrayPointer({ email: "a@example.com", workspaceId: "wk-bobbb1", createdAt: {} }, "wk-alice1")).toBe(false);
    expect(isStrayPointer(undefined, "wk-alice1")).toBe(false);
  });
});

describe("workspace-admin sweep-bots", () => {
  const services = [
    { id: "svc-template", name: "gateway" },
    { id: "svc-live", name: "bot-wLiveWorkspace1" },
    { id: "svc-gone", name: "bot-wGoneWorkspace1" },
    { id: "svc-hand", name: "my-bot" },
  ];
  const volumes = [
    { volumeId: "vol-template", name: "gateway-volume", serviceId: "svc-template", pendingDeletion: false },
    { volumeId: "vol-live", name: "bot-wliveworkspace1-volume", serviceId: "svc-live", pendingDeletion: false },
    { volumeId: "vol-gone", name: "bot-wgoneworkspace1-volume", serviceId: "svc-gone", pendingDeletion: false },
    { volumeId: "vol-old", name: "bot-wgoneworkspace1-volume", serviceId: "svc-gone", pendingDeletion: true },
    { volumeId: "vol-loose", name: "bot-wlooseworkspace-volume", serviceId: null, pendingDeletion: false },
    { volumeId: "vol-probe", name: "probe-volume", serviceId: null, pendingDeletion: false },
  ];

  it("lists only console-built bots whose workspace is gone, with the volumes still mounted on them", async () => {
    const { sweepPlan } = await import("@/scripts/workspace-admin.mjs");
    const plan = sweepPlan({ services, volumes, existing: new Set(["wLiveWorkspace1"]), templateServiceId: "svc-template" });
    expect(plan.orphans).toEqual([{ workspaceId: "wGoneWorkspace1", service: services[2], volumes: ["vol-gone"] }]);
    // Mounted on nothing, so nothing says whose it is: reported, never deleted.
    expect(plan.detached.map((volume: { volumeId: string }) => volume.volumeId)).toEqual(["vol-loose"]);
  });

  it("never offers the template, even under a bot's name, nor a bot whose workspace exists", async () => {
    const { sweepPlan } = await import("@/scripts/workspace-admin.mjs");
    const named = [{ id: "svc-template", name: "bot-wTemplateSpace1" }, ...services.slice(1, 2)];
    const plan = sweepPlan({ services: named, volumes, existing: new Set(["wLiveWorkspace1"]), templateServiceId: "svc-template" });
    expect(plan.orphans).toEqual([]);
  });
});

describe("workspace-admin merge-sign-in", () => {
  const NOW = Date.parse("2026-12-07T12:00:00Z");
  const ids = { primaryUid: "uid-primary", secondaryUid: "uid-second", discardId: "wDiscard01", workspaceId: "wJoined001", lineId: "extention_3", now: NOW };
  const expired = { uid: "uid-primary", accountId: "extention_3", expiresAt: NOW - 60_000, name: "E" };
  /** Everything as it is before the merge: the secondary owns a workspace with a bot. */
  const fresh = () => ({
    ...ids,
    primary: { email: "first@example.com", workspaceId: "wJoined001", joined: { workspaceId: "wJoined001", onboarding: { status: "skipped" } } },
    secondary: { email: "second@example.com", workspaceId: "wDiscard01" } as Record<string, unknown> | undefined,
    discard: { ownerUid: "uid-second", bot: { baseUrl: "https://bot-wdiscard01.example" },
      provisioning: { outcome: "done", railway: { serviceId: "svc-discard", volumeId: "vol-discard" } } } as Record<string, any> | undefined,
    joined: { ownerUid: "uid-owner", members: { "uid-primary": { role: "member" } },
      linkSessions: {
        "11111111-1111-1111-1111-111111111111": expired,
        "22222222-2222-2222-2222-222222222222": { ...expired, expiresAt: NOW + 60_000 },
        "33333333-3333-3333-3333-333333333333": { ...expired, uid: "uid-owner" },
        "44444444-4444-4444-4444-444444444444": { ...expired, accountId: "sales" },
      } } as Record<string, any>,
    services: [{ id: "svc-template", name: "gateway" }, { id: "svc-discard", name: "bot-wDiscard01" }, { id: "svc-joined", name: "bot-wJoined001" }],
    volumes: [
      { volumeId: "vol-template", serviceId: "svc-template", pendingDeletion: false },
      { volumeId: "vol-discard", serviceId: "svc-discard", pendingDeletion: false },
      { volumeId: "vol-joined", serviceId: "svc-joined", pendingDeletion: false },
    ],
    templateServiceId: "svc-template", pictures: 4 as number | null,
  });
  const plan = async (state: ReturnType<typeof fresh>) =>
    (await import("@/scripts/workspace-admin.mjs")).mergePlan(state) as { refuse?: string; steps?: string[] };

  it("tears the secondary's own workspace down around the alias, and only that workspace's bot", async () => {
    expect(await plan(fresh())).toEqual({
      steps: ["fence", "service", "volumes", "pictures", "alias", "workspace", "sessions"],
      service: { id: "svc-discard", name: "bot-wDiscard01" }, volumes: ["vol-discard"],
      // Only the expired attempts on this line by either sign-in.
      sessions: ["11111111-1111-1111-1111-111111111111"], aliased: false,
    });
  });

  it("picks up where a failed run stopped, and finds nothing to do once merged", async () => {
    // The service is gone; its volume, detached, is still found through the run record.
    const afterService = fresh();
    afterService.services = afterService.services.filter((each) => each.id !== "svc-discard");
    afterService.volumes[1] = { volumeId: "vol-discard", serviceId: null as unknown as string, pendingDeletion: false };
    expect((await plan(afterService)).steps).toEqual(["fence", "volumes", "pictures", "alias", "workspace", "sessions"]);

    // Aliased, but the workspace tree is still there.
    const afterAlias = { ...afterService, volumes: [], pictures: 0,
      primary: { ...fresh().primary, linkedSignIns: ["uid-second"] }, secondary: { aliasOf: "uid-primary" } };
    expect((await plan(afterAlias)).steps).toEqual(["fence", "workspace", "sessions"]);

    const done = { ...afterAlias, discard: undefined, joined: { ...fresh().joined, linkSessions: {} } };
    expect(await plan(done)).toMatchObject({ steps: [], aliased: true });
  });

  it.each<[string, (state: ReturnType<typeof fresh>) => void, RegExp]>([
    ["the same uid twice", (s) => { s.secondaryUid = s.primaryUid; }, /two different uids/],
    ["the joined workspace as the one to discard", (s) => { s.discardId = s.workspaceId; }, /two different workspace ids/],
    ["a primary that is itself an alias", (s) => { s.primary = { ...s.primary, aliasOf: "uid-x" } as never; }, /itself an alias/],
    ["a primary not in the workspace by invite", (s) => { s.primary = { ...s.primary, joined: null } as never; }, /not in wJoined001 by invite/],
    ["a primary with no member entry", (s) => { s.joined.members = {}; }, /no member entry/],
    ["a secondary already in the workspace too", (s) => { s.joined.members["uid-second"] = { role: "member" }; }, /also lists uid-second/],
    ["a secondary pointing elsewhere", (s) => { s.secondary = { workspaceId: "wSomewhere" }; }, /points at wSomewhere/],
    ["a secondary that joined somewhere by invite", (s) => { s.secondary = { ...s.secondary, joined: { workspaceId: "wDiscard01" } }; }, /joined a workspace by invite/],
    ["a discard workspace someone else owns", (s) => { s.discard!.ownerUid = "uid-owner"; }, /not owned by uid-second/],
    ["a discard workspace with people in it", (s) => { s.discard!.members = { "uid-dave": { role: "member" } }; }, /other people in it/],
    ["a bot being built", (s) => { s.discard!.provisioning = { outcome: "running", lease: { until: new Date(NOW + 30_000).toISOString() } }; }, /being built/],
    ["a bot being updated", (s) => { s.discard!.release = { lease: { holder: "x", until: new Date(NOW + 30_000).toISOString() } }; }, /being updated/],
    ["a half-made link", (s) => { s.primary = { ...s.primary, linkedSignIns: ["uid-second"] } as never; }, /disagree/],
    ["no way to check the pictures", (s) => { s.pictures = null; }, /R2_\* is not set/],
    ["a template carrying the bot's name", (s) => { s.templateServiceId = "svc-discard"; }, /template service/],
  ])("refuses %s", async (_case, change, reason) => {
    const state = fresh();
    change(state);
    const result = await plan(state);
    expect(result.refuse).toMatch(reason);
  });
});
