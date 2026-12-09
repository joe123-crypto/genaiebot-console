import { describe, expect, it } from "vitest";
import { facebookOnly, pushSession, sessionUser } from "../src/lib/facebook-groups/push.mjs";
import { deriveBotToken } from "../scripts/workspace-admin.mjs";

const SECRET = "s".repeat(40);
const STATE = {
  cookies: [
    { name: "c_user", value: "4242", domain: ".facebook.com" },
    { name: "xs", value: "secret", domain: ".facebook.com" },
    { name: "sid", value: "other", domain: ".google.com" },
  ],
  origins: [{ origin: "https://www.facebook.com", localStorage: [] }, { origin: "https://mail.google.com", localStorage: [] }],
};

function fakeFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

describe("facebook session push", () => {
  it("sends only Facebook's cookies, with the workspace's bot token", async () => {
    const { calls, impl } = fakeFetch(200, { ok: true, status: 200, line: "fb-shop1", facebookUserId: "4242", change: "created" });
    const answer = await pushSession({ origin: "https://bot.example", workspaceId: "wz_test12", name: "shop1",
      storageState: STATE, actor: "joe", fetchImpl: impl, secret: SECRET });
    expect(answer.line).toBe("fb-shop1");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://bot.example/internal/console/facebook");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${deriveBotToken("wz_test12", SECRET)}`);
    const sent = JSON.parse(String(calls[0].init.body));
    expect(sent).toMatchObject({ op: "session", name: "shop1", actor: "joe" });
    expect(sent.storageState.cookies.map((c: { name: string }) => c.name)).toEqual(["c_user", "xs"]);
    expect(sent.storageState.origins).toEqual([{ origin: "https://www.facebook.com", localStorage: [] }]);
  });

  it("uses the bot's own token when one is given", async () => {
    const { calls, impl } = fakeFetch(200, { ok: true, status: 200, line: "fb-shop1", facebookUserId: "4242", change: "updated" });
    await pushSession({ origin: "https://bot.example", workspaceId: "wz_test12", name: "shop1",
      storageState: STATE, fetchImpl: impl, secret: SECRET, token: "own-token" });
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer own-token");
  });

  it("refuses before sending anything when the profile is signed out or the name is bad", async () => {
    const { calls, impl } = fakeFetch(200, { ok: true });
    const signedOut = { cookies: [{ name: "c_user", value: "1", domain: ".evil-facebook.com" }], origins: [] };
    await expect(pushSession({ origin: "https://bot.example", workspaceId: "wz_test12", name: "shop1",
      storageState: signedOut, fetchImpl: impl, secret: SECRET })).rejects.toThrow(/not signed in/);
    await expect(pushSession({ origin: "https://bot.example", workspaceId: "wz_test12", name: "../x",
      storageState: STATE, fetchImpl: impl, secret: SECRET })).rejects.toThrow(/Line names/);
    await expect(pushSession({ origin: "http://bot.example", workspaceId: "wz_test12", name: "shop1",
      storageState: STATE, fetchImpl: impl, secret: SECRET })).rejects.toThrow(/bare https origin/);
    expect(calls).toHaveLength(0);
  });

  it("reports the bot's own reason for a refusal", async () => {
    const { impl } = fakeFetch(409, { ok: false, status: 409, error: "This line has been deleted." });
    await expect(pushSession({ origin: "https://bot.example", workspaceId: "wz_test12", name: "shop1",
      storageState: STATE, fetchImpl: impl, secret: SECRET })).rejects.toThrow("The bot refused: This line has been deleted.");
    const missing = fakeFetch(404, { error: "not found" });
    await expect(pushSession({ origin: "https://bot.example", workspaceId: "wz_test12", name: "shop1",
      storageState: STATE, fetchImpl: missing.impl, secret: SECRET })).rejects.toThrow(/predates Facebook lines/);
  });

  it("filters and reads sessions", () => {
    expect(sessionUser(facebookOnly(STATE))).toBe("4242");
    expect(() => sessionUser({ cookies: [] })).toThrow(/not signed in/);
  });
});
