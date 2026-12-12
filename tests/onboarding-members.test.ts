import { beforeEach, describe, expect, it, vi } from "vitest";
import { getWorkspace, finishOnboarding, type Workspace } from "@/src/lib/workspace";
import { connectedAccounts } from "@/src/lib/account-client";
import { requireOnboarding } from "@/src/lib/onboarding";
import { FULL_ACCESS, READ_ACCESS } from "@/src/domains/workspace-access";

vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`REDIRECT ${path}`); } }));
vi.mock("@/src/lib/account-client", () => ({ connectedAccounts: vi.fn() }));
vi.mock("@/src/lib/facebook-client", async (original) => ({ ...await original<typeof import("@/src/lib/facebook-client")>(), facebookRequest: vi.fn(async () => ({ lines: [] })) }));
vi.mock("@/src/lib/telegram-client", async (original) => ({ ...await original<typeof import("@/src/lib/telegram-client")>(), telegramRequest: vi.fn(async () => ({ lines: [] })) }));

const member = { uid: "test-operator", name: "New member", email: "member@example.com", role: "member" as const,
  access: FULL_ACCESS, joinedAt: null };
let workspace: Workspace;

beforeEach(() => {
  vi.clearAllMocks();
  workspace = { id: "w-invited1", name: "Shared", ownerUid: "owner", bot: { baseUrl: "https://bot.example" },
    onboarding: "done", memberOnboarding: "pending", members: [member],
    lines: { sessions: {}, linkedBy: { default: { uid: "owner", name: "Owner" } } } };
  vi.mocked(getWorkspace).mockImplementation(async () => workspace);
  vi.mocked(connectedAccounts).mockResolvedValue(["default"]);
});

describe("invited member onboarding", () => {
  it("starts with linking their own account, even when a teammate is connected", async () => {
    await expect(requireOnboarding()).rejects.toThrow("REDIRECT /onboarding/channels");
    await expect(requireOnboarding("whatsapp")).resolves.toMatchObject({ facts: { connectedLines: 0 }, steps: ["whatsapp", "campaign"] });
    await expect(requireOnboarding("bot")).rejects.toThrow("REDIRECT /onboarding/channels");
    await expect(requireOnboarding("campaign")).rejects.toThrow("REDIRECT /onboarding/channels");
  });

  it("resumes at campaign creation once their own account is connected", async () => {
    workspace.lines!.linkedBy.sales = { uid: member.uid, name: member.name };
    vi.mocked(connectedAccounts).mockResolvedValue(["default", "sales"]);
    await expect(requireOnboarding()).rejects.toThrow("REDIRECT /onboarding/campaign");
  });

  it("never creates a bot for an invited admin", async () => {
    workspace.members = [{ ...member, role: "admin" }];
    workspace.bot = null;
    await expect(requireOnboarding("bot")).rejects.toThrow("REDIRECT /onboarding/channels");
    await expect(requireOnboarding("whatsapp")).resolves.toMatchObject({ facts: { hasBot: false } });
    expect(connectedAccounts).not.toHaveBeenCalled();
  });

  it("finishes automatically after linking when campaigns are read-only", async () => {
    workspace.members = [{ ...member, access: { ...READ_ACCESS, lines: "write" } }];
    workspace.lines!.linkedBy.sales = { uid: member.uid, name: member.name };
    vi.mocked(connectedAccounts).mockResolvedValue(["sales"]);
    await expect(requireOnboarding()).rejects.toThrow("REDIRECT /");
    expect(finishOnboarding).toHaveBeenCalledWith("done");
  });

  it("keeps a read-only invite read-only and completes steps that need writes", async () => {
    workspace.members = [{ ...member, access: READ_ACCESS }];
    await expect(requireOnboarding()).rejects.toThrow("REDIRECT /");
    expect(finishOnboarding).toHaveBeenCalledWith("done");
    expect(connectedAccounts).not.toHaveBeenCalled();
  });

  it.each(["done", "skipped"] as const)("does not show personal setup again after %s", async (status) => {
    workspace.memberOnboarding = status;
    workspace.onboarding = "pending";
    await expect(requireOnboarding()).rejects.toThrow("REDIRECT /");
  });
});
