import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { confirmOnboardingChannelAction } from "@/app/onboarding/actions";
import { facebookRequest } from "@/src/lib/facebook-client";
import { telegramRequest } from "@/src/lib/telegram-client";
import { recordChannelLinked } from "@/src/lib/line-registry";
import { writeDenial } from "@/src/lib/workspace-guard";
import { getWorkspace } from "@/src/lib/workspace";
import { TEST_OPERATOR, TEST_WORKSPACE } from "./auth-fixture";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/src/lib/line-registry", () => ({ recordChannelLinked: vi.fn() }));
vi.mock("@/src/lib/workspace-guard", async (original) => ({ ...await original<typeof import("@/src/lib/workspace-guard")>(), writeDenial: vi.fn() }));
vi.mock("@/src/lib/facebook-client", async (original) => ({ ...await original<typeof import("@/src/lib/facebook-client")>(), facebookRequest: vi.fn() }));
vi.mock("@/src/lib/telegram-client", async (original) => ({ ...await original<typeof import("@/src/lib/telegram-client")>(), telegramRequest: vi.fn() }));

const line = (id: string, signedIn = true) => ({ line: id, name: "default", hasSession: true, signedIn,
  facebookUserId: null, telegramUserId: null, phone: null, checkedAt: null, groupsRefreshedAt: null, groupCount: 0, error: null });
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getWorkspace).mockResolvedValue(TEST_WORKSPACE);
  vi.mocked(writeDenial).mockResolvedValue(null);
  vi.mocked(recordChannelLinked).mockResolvedValue(undefined);
  vi.mocked(facebookRequest).mockResolvedValue({ lines: [line("fb-default")] });
  vi.mocked(telegramRequest).mockResolvedValue({ lines: [line("tg-default")] });
});

describe("confirming an onboarding channel", () => {
  it.each(["facebook", "telegram"] as const)("verifies %s on the bot before recording attribution", async (channel) => {
    const id = channel === "facebook" ? "fb-default" : "tg-default";
    expect(await confirmOnboardingChannelAction(channel, id)).toEqual({ ok: true });
    expect(recordChannelLinked).toHaveBeenCalledWith(TEST_OPERATOR, TEST_WORKSPACE, id);
  });
  it("refuses read-only members before contacting the bot", async () => {
    vi.mocked(writeDenial).mockResolvedValue({ ok: false, detail: "Read only" });
    expect(await confirmOnboardingChannelAction("telegram", "tg-default")).toEqual({ ok: false, detail: "Read only" });
    expect(telegramRequest).not.toHaveBeenCalled(); expect(recordChannelLinked).not.toHaveBeenCalled();
  });
  it("rejects a saved session that is not signed in", async () => {
    vi.mocked(telegramRequest).mockResolvedValue({ lines: [line("tg-default", false)] });
    expect(await confirmOnboardingChannelAction("telegram", "tg-default")).toMatchObject({ ok: false });
    expect(recordChannelLinked).not.toHaveBeenCalled();
  });
  it("does not attribute someone else's account to an invitee", async () => {
    vi.mocked(getWorkspace).mockResolvedValue({ ...TEST_WORKSPACE, memberOnboarding: "pending" });
    expect(await confirmOnboardingChannelAction("facebook", "fb-default")).toMatchObject({ ok: false });
    expect(facebookRequest).not.toHaveBeenCalled(); expect(recordChannelLinked).not.toHaveBeenCalled();
  });
  it("accepts an invitee's automatic account name after checking it", async () => {
    const id = `tg-default-${createHash("sha256").update(TEST_OPERATOR.uid).digest("hex").slice(0, 12)}-10`;
    vi.mocked(getWorkspace).mockResolvedValue({ ...TEST_WORKSPACE, memberOnboarding: "pending" });
    vi.mocked(telegramRequest).mockResolvedValue({ lines: [line(id)] });
    expect(await confirmOnboardingChannelAction("telegram", id)).toEqual({ ok: true });
  });
  it("keeps setup open when attribution cannot be saved", async () => {
    vi.mocked(recordChannelLinked).mockRejectedValue(new Error("private database detail"));
    const outcome = await confirmOnboardingChannelAction("telegram", "tg-default");
    expect(outcome).toMatchObject({ ok: false });
    expect(JSON.stringify(outcome)).not.toContain("private database detail");
  });
});
