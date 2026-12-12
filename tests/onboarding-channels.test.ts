import { beforeEach, describe, expect, it, vi } from "vitest";
import { onboardingFacts, requireOnboarding } from "@/src/lib/onboarding";
import { connectedAccounts } from "@/src/lib/account-client";
import { facebookRequest } from "@/src/lib/facebook-client";
import { telegramRequest } from "@/src/lib/telegram-client";
import { getWorkspace } from "@/src/lib/workspace";
import { TEST_WORKSPACE, TEST_OPERATOR } from "./auth-fixture";
import { initialChannelName } from "@/src/domains/onboarding-channel";
import { FULL_ACCESS } from "@/src/domains/workspace-access";

vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`REDIRECT ${path}`); } }));
vi.mock("@/src/lib/account-client", () => ({ connectedAccounts: vi.fn(async () => []) }));
vi.mock("@/src/lib/facebook-client", async (original) => ({ ...await original<typeof import("@/src/lib/facebook-client")>(), facebookRequest: vi.fn() }));
vi.mock("@/src/lib/telegram-client", async (original) => ({ ...await original<typeof import("@/src/lib/telegram-client")>(), telegramRequest: vi.fn() }));

const line = (prefix: string) => ({ line: `${prefix}-default`, name: "default", hasSession: true, signedIn: true,
  checkedAt: null, error: null, groupsRefreshedAt: null, groupCount: 0, phone: null, telegramUserId: null, facebookUserId: null });
beforeEach(() => {
  vi.mocked(connectedAccounts).mockReset().mockResolvedValue([]);
  vi.mocked(facebookRequest).mockReset().mockResolvedValue({ lines: [] });
  vi.mocked(telegramRequest).mockReset().mockResolvedValue({ lines: [] });
  vi.mocked(getWorkspace).mockResolvedValue({ ...TEST_WORKSPACE, onboarding: "pending" });
});

describe("any connected channel satisfies onboarding", () => {
  it.each(["facebook", "telegram"])("unlocks campaign creation for %s without WhatsApp", async (channel) => {
    vi.mocked(channel === "facebook" ? facebookRequest : telegramRequest).mockResolvedValue({ lines: [line(channel === "facebook" ? "fb" : "tg")] });
    await expect(requireOnboarding()).rejects.toThrow("REDIRECT /onboarding/campaign");
    await expect(requireOnboarding("campaign")).resolves.toMatchObject({ facts: { connectedLines: 1 } });
  });
  it("counts a signed-in channel even when WhatsApp is temporarily unavailable", async () => {
    vi.mocked(connectedAccounts).mockRejectedValue(new Error("gateway unavailable"));
    vi.mocked(telegramRequest).mockResolvedValue({ lines: [line("tg")] });
    expect(await onboardingFacts(TEST_WORKSPACE)).toEqual({ hasBot: true, connectedLines: 1 });
  });
  it("does not count another person's channel as the invitee's connection", async () => {
    const workspace = { ...TEST_WORKSPACE, memberOnboarding: "pending" as const, ownerUid: "owner",
      members: [{ ...TEST_OPERATOR, role: "member" as const, access: FULL_ACCESS, joinedAt: null }],
      lines: { sessions: {}, linkedBy: { "tg-default": { uid: "owner", name: "Owner" } } } };
    vi.mocked(telegramRequest).mockResolvedValue({ lines: [line("tg")] });
    expect(await onboardingFacts(workspace, TEST_OPERATOR.uid)).toMatchObject({ connectedLines: 0 });
    workspace.lines.linkedBy["tg-default"].uid = TEST_OPERATOR.uid;
    expect(await onboardingFacts(workspace, TEST_OPERATOR.uid)).toMatchObject({ connectedLines: 1 });
  });
  it("does not overwrite existing names while skipping the name field", () => {
    expect(initialChannelName([], "tg", "default")).toBe("default");
    expect(initialChannelName([{ line: "tg-default" }, { line: "tg-default-2" }], "tg", "default")).toBe("default-3");
  });
});
