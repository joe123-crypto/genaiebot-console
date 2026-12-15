import { beforeEach, describe, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";
import { skipOnboardingCampaignAction } from "@/app/onboarding/actions";
import { createCampaignAction } from "@/app/campaigns/new/actions";
import { requireOperator } from "@/src/lib/auth";
import { connectedAccounts } from "@/src/lib/account-client";
import { finishOnboarding, getWorkspace, type Workspace } from "@/src/lib/workspace";
import { FULL_ACCESS } from "@/src/domains/workspace-access";

vi.mock("next/navigation", () => ({ redirect: vi.fn((path: string) => { throw new Error(`REDIRECT ${path}`); }) }));
vi.mock("@/app/campaigns/new/actions", () => ({ createCampaignAction: vi.fn() }));
vi.mock("@/src/lib/account-client", () => ({ connectedAccounts: vi.fn() }));
vi.mock("@/src/lib/facebook-client", async (original) => ({ ...await original<typeof import("@/src/lib/facebook-client")>(), facebookRequest: vi.fn(async () => ({ lines: [] })) }));
vi.mock("@/src/lib/telegram-client", async (original) => ({ ...await original<typeof import("@/src/lib/telegram-client")>(), telegramRequest: vi.fn(async () => ({ lines: [] })) }));

const member = { uid: "test-operator", name: "Test Operator", email: "operator@example.com",
  role: "member" as const, access: FULL_ACCESS, joinedAt: null };
let workspace: Workspace;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(finishOnboarding).mockResolvedValue(undefined);
  workspace = { id: "test-workspace", name: "Test workspace", ownerUid: member.uid,
    bot: { baseUrl: "https://bot.example" }, onboarding: "pending" };
  vi.mocked(getWorkspace).mockImplementation(async () => workspace);
  vi.mocked(connectedAccounts).mockResolvedValue(["default"]);
});

describe("skipOnboardingCampaignAction", () => {
  it.each(["owner", "invitee"])("finishes %s setup before opening the dashboard, without creating a campaign", async (role) => {
    if (role === "invitee") {
      workspace.ownerUid = "owner";
      workspace.members = [member];
      workspace.memberOnboarding = "pending";
      workspace.lines = { sessions: {}, linkedBy: { default: { uid: member.uid, name: member.name } } };
    }
    await expect(skipOnboardingCampaignAction()).rejects.toThrow("REDIRECT /");
    expect(requireOperator).toHaveBeenCalled();
    expect(finishOnboarding).toHaveBeenCalledExactlyOnceWith();
    expect(vi.mocked(finishOnboarding).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(redirect).mock.invocationCallOrder[0]);
    expect(createCampaignAction).not.toHaveBeenCalled();
  });

  it("keeps bot creation required even for a direct action request", async () => {
    workspace.bot = null;
    await expect(skipOnboardingCampaignAction()).rejects.toThrow("REDIRECT /onboarding/bot");
    expect(finishOnboarding).not.toHaveBeenCalled();
  });

  it("keeps channel connection required even for a direct action request", async () => {
    vi.mocked(connectedAccounts).mockResolvedValue([]);
    await expect(skipOnboardingCampaignAction()).rejects.toThrow("REDIRECT /onboarding/channels");
    expect(finishOnboarding).not.toHaveBeenCalled();
  });

  it("requires an invitee's own connected channel", async () => {
    workspace.ownerUid = "owner";
    workspace.members = [member];
    workspace.memberOnboarding = "pending";
    workspace.lines = { sessions: {}, linkedBy: { default: { uid: "owner", name: "Owner" } } };
    await expect(skipOnboardingCampaignAction()).rejects.toThrow("REDIRECT /onboarding/channels");
    expect(finishOnboarding).not.toHaveBeenCalled();
  });

  it("does not redirect when completion cannot be recorded", async () => {
    vi.mocked(finishOnboarding).mockRejectedValue(new Error("Firestore is unavailable."));
    await expect(skipOnboardingCampaignAction()).rejects.toThrow("Firestore is unavailable.");
    expect(redirect).not.toHaveBeenCalled();
    expect(createCampaignAction).not.toHaveBeenCalled();
  });
});
