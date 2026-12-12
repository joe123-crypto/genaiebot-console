import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkBotAccountControls, BotConnectError } from "@/src/lib/bot-connect";
import { deriveBotToken } from "@/src/lib/workspace";
import { TEST_WORKSPACE } from "./auth-fixture";

beforeEach(() => {
  vi.stubEnv("BOT_TOKEN_SECRET", "a-test-secret-long-enough-for-the-workspace-token");
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("WhatsApp readiness before onboarding", () => {
  it("requires a valid live account-status response using this workspace's credentials", async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ observedAt: new Date().toISOString(), accounts: [] }));
    await checkBotAccountControls("https://bot.example", TEST_WORKSPACE);
    expect(fetch).toHaveBeenCalledWith("https://bot.example/internal/console/accounts", expect.objectContaining({
      cache: "no-store", signal: expect.any(AbortSignal),
      headers: { accept: "application/json", authorization: `Bearer ${deriveBotToken(TEST_WORKSPACE.id)}` },
    }));
  });

  it.each([401, 503, 504])("does not treat HTTP %s as ready or expose upstream errors", async (status) => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ error: "private upstream diagnostic" }, { status }));
    await expect(checkBotAccountControls("https://bot.example", TEST_WORKSPACE))
      .rejects.toThrow("Your bot's WhatsApp controls are still starting.");
  });

  it("does not treat an incomplete status response as ready", async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ accounts: [] }));
    await expect(checkBotAccountControls("https://bot.example", TEST_WORKSPACE)).rejects.toBeInstanceOf(BotConnectError);
  });

  it("keeps waiting after a connection timeout", async () => {
    vi.mocked(fetch).mockRejectedValue(new DOMException("Timed out", "TimeoutError"));
    await expect(checkBotAccountControls("https://bot.example", TEST_WORKSPACE))
      .rejects.toThrow("Your bot's WhatsApp controls are still starting.");
  });
});
