/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A member with read access must not be able to change anything, whatever
 * their browser sends: a server action is a reachable POST whether or not its
 * button is rendered, and the bot trusts every call carrying the workspace's
 * token. Globbed like auth-coverage, so an action or route added later without
 * its access check fails here the day it is added.
 */
vi.mock("@/src/config", async (original) => ({
  ...await original<typeof import("@/src/config")>(),
  BOT_SOURCE: "remote", WRITE_SOURCE: "remote", WRITES_ENABLED: true, ACCOUNT_WRITES_ENABLED: true,
}));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(),
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/src/lib/campaign-upload", async (original) => ({
  ...await original<typeof import("@/src/lib/campaign-upload")>(),
  imageUploadConfigured: () => true, signCampaignUpload: vi.fn(async () => { throw new Error("signed an upload"); }),
}));
vi.mock("@/src/lib/bot-provisioning", async (original) => ({
  ...await original<typeof import("@/src/lib/bot-provisioning")>(),
  provisioningEnabled: () => true, startProvisioning: vi.fn(async () => { throw new Error("started provisioning"); }),
}));

import { apiOperator, requireOperator } from "@/src/lib/auth";
import { finishOnboarding, getWorkspace, loadWorkspace, type Workspace } from "@/src/lib/workspace";
import { READ_ACCESS, PRESETS } from "@/src/domains/workspace-access";
import { startProvisioning } from "@/src/lib/bot-provisioning";
import { signCampaignUpload } from "@/src/lib/campaign-upload";

const actions = import.meta.glob(["../app/**/actions.ts", "../app/**/caption-ai-actions.ts"]);
const apis = import.meta.glob("../app/api/**/route.ts");

/** Exports that change nothing in the workspace: reads, and this browser's own cookies. */
const NOT_WRITES = new Set([
  "checkCustomerBotAction", "captionLinkAccountsAction", "setDisplayTimezoneAction", "setThemeAction",
  // Joining is the joiner's own choice, made with an invite rather than an area's access.
  "acceptInviteAction",
  // Anyone but the owner may leave.
  "leaveWorkspaceAction",
]);

const VIEWER = { uid: "uid-viewer", email: "viewer@example.com", name: "Viewer" };
const SHARED: Workspace = {
  id: "w-shared01", name: "Shared", ownerUid: "uid-owner", bot: { baseUrl: "https://bot.example" }, onboarding: "done",
  members: [{ uid: VIEWER.uid, email: VIEWER.email, name: VIEWER.name, role: "member", access: READ_ACCESS, joinedAt: null }],
};
const fetchSpy = vi.fn(() => { throw new Error("reached the network"); });
const REFUSED = /view .* but not change them|owner or an admin|Only the workspace's owner/;

function as(workspace: Workspace) {
  vi.mocked(getWorkspace).mockImplementation(async () => workspace);
  vi.mocked(loadWorkspace).mockImplementation(async () => workspace);
}

beforeEach(() => {
  fetchSpy.mockClear(); vi.stubGlobal("fetch", fetchSpy);
  vi.mocked(finishOnboarding).mockClear();
  vi.mocked(requireOperator).mockResolvedValue(VIEWER);
  vi.mocked(apiOperator).mockResolvedValue(VIEWER);
  vi.stubEnv("OPENROUTER_API_KEY", "server-key");
  as(SHARED);
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(signCampaignUpload).not.toHaveBeenCalled();
  expect(startProvisioning).not.toHaveBeenCalled();
  expect(finishOnboarding).not.toHaveBeenCalled();
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
});

const detailOf = (value: unknown) => (value && typeof value === "object" ? (value as { detail?: unknown }).detail : undefined);

describe("a read-only member changes nothing", () => {
  for (const [path, load] of Object.entries(actions)) {
    it(`is refused by every write in ${path}`, async () => {
      const module = await load() as Record<string, (...args: unknown[]) => unknown>;
      for (const [name, action] of Object.entries(module)) {
        if (typeof action !== "function" || NOT_WRITES.has(name)) continue;
        // Leaving onboarding navigates instead of returning a write denial.
        // This member cannot end the owner's setup; the afterEach checks that.
        if (name === "skipOnboardingCampaignAction") {
          as({ ...SHARED, onboarding: "pending" });
          await expect(action()).rejects.toThrow("REDIRECT /");
          continue;
        }
        const outcome = await action({ slug: "demo", caption: "x" }, "demo", true);
        expect(detailOf(outcome), `${name} in ${path}`).toMatch(REFUSED);
      }
    });
  }

  const request = () => new Request("http://localhost:3000/api/x", {
    method: "POST",
    headers: { origin: "http://localhost:3000", host: "localhost:3000", "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  for (const [path, load] of Object.entries(apis)) {
    if (path.includes("/auth/") || path.includes("/internal/") || path.includes("/api/workspace/")) continue;
    // This POST carries authenticated read queries only; its workspace isolation
    // and fresh membership checks are exercised in live-batch-route.test.ts.
    if (path === "../app/api/live/batch/route.ts") continue;
    it(`refuses every write handler in ${path}`, async () => {
      const module = await load() as Record<string, (request: Request, context: unknown) => Promise<Response>>;
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        if (!module[method]) continue;
        const response = await module[method](request(), { params: Promise.resolve({ path: [] }) });
        expect(response.status, `${method} ${path}`).toBe(403);
        expect((await response.json()).error).toMatch(REFUSED);
      }
    });
  }
});

describe("a member is held to the areas they were given", () => {
  const EDITOR: Workspace = { ...SHARED, members: [{ ...SHARED.members![0], access: PRESETS.editor.access }] };

  it("may not change settings or the customer bot with the editor preset", async () => {
    as(EDITOR);
    const { saveCapSettingsAction } = await import("@/app/settings/actions");
    expect(detailOf(await saveCapSettingsAction({} as never, {} as never))).toMatch(REFUSED);
    const { publishCustomerBotAction } = await import("@/app/customer-bot/actions");
    expect(detailOf(await publishCustomerBotAction({} as never, ""))).toMatch(REFUSED);
  });

  it("is refused when the fresh registry no longer matches the request's workspace", async () => {
    vi.mocked(loadWorkspace).mockResolvedValue({ ...SHARED, id: "w-elsewhere" });
    const { deleteCampaignAction } = await import("@/app/campaigns/actions");
    expect(await deleteCampaignAction("demo")).toEqual({ ok: false, detail: expect.stringMatching(/workspace changed/) });
  });

  it("is refused when the registry cannot be read", async () => {
    vi.mocked(loadWorkspace).mockRejectedValue(new Error("down"));
    const { deleteCampaignAction } = await import("@/app/campaigns/actions");
    expect(await deleteCampaignAction("demo")).toEqual({ ok: false, detail: expect.stringMatching(/could not be loaded/) });
  });
});
