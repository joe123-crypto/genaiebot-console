import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FACEBOOK_OFF, FACEBOOK_UNSUPPORTED, FacebookApiError, checkFacebookGroups, checkFacebookLines, facebookRequest } from "@/src/lib/facebook-client";

const target = { baseUrl: "https://bot.example", token: "t".repeat(43), workspaceId: "wz_test12" };
const fetchMock = vi.fn<typeof fetch>();
const line = { line: "fb-test1", name: "test1", facebookUserId: "61591825314084", hasSession: true, signedIn: true,
  checkedAt: "2026-12-09T21:35:12.060617Z", error: null, groupsRefreshedAt: "2026-12-09T22:50:30.439171Z", groupCount: 8 };

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

async function failure(promise: Promise<unknown>) {
  try { await promise; } catch (error) { return error as FacebookApiError; }
  throw new Error("expected a failure");
}

describe("the bot's Facebook route", () => {
  it("posts one operation with the workspace token", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ lines: [line], ok: true, status: 200 }));
    const body = await facebookRequest({ op: "lines" }, target);
    expect(checkFacebookLines(body)).toEqual([line]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://bot.example/internal/console/facebook");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${target.token}`);
    expect(JSON.parse(String(init?.body))).toEqual({ op: "lines" });
  });

  it("tells Facebook switched off, an old bot and a missing line apart", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 503, error: "Facebook groups are not enabled on this bot." }, { status: 503 }));
    expect(await failure(facebookRequest({ op: "lines" }, target))).toMatchObject({ availability: "off", message: FACEBOOK_OFF });
    fetchMock.mockResolvedValueOnce(Response.json({ error: "not found" }, { status: 404 }));
    expect(await failure(facebookRequest({ op: "lines" }, target))).toMatchObject({ availability: "unsupported", message: FACEBOOK_UNSUPPORTED });
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 404, error: "There is no Facebook line fb-gone." }, { status: 404 }));
    const missing = await failure(facebookRequest({ op: "check", line: "fb-gone" }, target));
    expect([missing.status, missing.availability, missing.message]).toEqual([404, undefined, "There is no Facebook line fb-gone."]);
  });

  it("explains a busy line, a lost session and bad credentials in the console's words", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 409, error: "fb-test1 is busy posting or being checked; try again in a few minutes." }, { status: 409 }));
    expect((await failure(facebookRequest({ op: "check", line: "fb-test1" }, target))).message).toMatch(/busy: a campaign is posting/);
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 409, error: "fb-test1 has no session; push one first." }, { status: 409 }));
    expect((await failure(facebookRequest({ op: "refresh", line: "fb-test1" }, target))).message).toMatch(/Use Reconnect/);
    fetchMock.mockResolvedValueOnce(Response.json({ error: "unauthorized" }, { status: 401 }));
    expect((await failure(facebookRequest({ op: "lines" }, target))).message).toMatch(/rejected the console's credentials/);
    fetchMock.mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));
    expect((await failure(facebookRequest({ op: "refresh", line: "fb-test1" }, target))).message).toMatch(/didn't answer in time/);
  });

  it("refuses an answer it cannot trust", async () => {
    expect(() => checkFacebookLines({ lines: [{ ...line, line: "default" }] })).toThrow(/incomplete Facebook account status/);
    expect(() => checkFacebookLines({ lines: [{ ...line, groupCount: -1 }] })).toThrow(FacebookApiError);
    expect(checkFacebookGroups({ groups: [{ jid: "111@facebook", id: "111", name: "Deals", url: null, saved: true }] }))
      .toEqual([{ jid: "111@facebook", id: "111", name: "Deals", url: null, saved: true }]);
    expect(() => checkFacebookGroups({ groups: [{ jid: "1@g.us", id: "1", name: "x", url: null, saved: false }] })).toThrow(/incomplete/);
    fetchMock.mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 502 }));
    expect((await failure(facebookRequest({ op: "lines" }, target))).message).toMatch(/invalid response/);
  });
});
