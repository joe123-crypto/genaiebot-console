import { TEST_ACTOR } from "./auth-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ writes: true }));
vi.mock("@/src/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/config")>()),
  get WRITES_ENABLED() { return config.writes; },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { checkFacebookAction, connectFacebookAction, disconnectFacebookAction, loadFacebookLines } from "@/app/channels/facebook-actions";

const fetchMock = vi.fn<typeof fetch>();
const XS = "12%3AabcDEF%3A2%3A1733700000%3A-1%3A1234";
const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));

beforeEach(() => { config.writes = true; fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

describe("Facebook account actions", () => {
  it("connects: stores the session, proves it signs in, then reads the groups", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ ok: true, status: 200, line: "fb-shop1", facebookUserId: "4242", change: "created" }))
      .mockResolvedValueOnce(Response.json({ ok: true, status: 200, line: "fb-shop1", signedIn: true }))
      .mockResolvedValueOnce(Response.json({ ok: true, status: 200, line: "fb-shop1", groupCount: 7 }));
    const outcome = await connectFacebookAction("Shop1", { kind: "pair", cUser: "4242", xs: XS });
    expect(outcome).toEqual({ ok: true, message: "Connected fb-shop1 as Facebook user 4242. 7 groups found." });
    const [session, check, refresh] = sent();
    expect(session).toMatchObject({ op: "session", name: "shop1", actor: TEST_ACTOR });
    expect(session.storageState.cookies.map((c: { name: string }) => c.name)).toEqual(["c_user", "xs"]);
    expect([check, refresh]).toEqual([{ op: "check", line: "fb-shop1" }, { op: "refresh", line: "fb-shop1" }]);
    expect(JSON.stringify(outcome)).not.toContain(XS);
  });

  it("says plainly when Facebook does not accept the cookies", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ ok: true, status: 200, line: "fb-shop1", facebookUserId: "4242" }))
      .mockResolvedValueOnce(Response.json({ ok: true, status: 200, line: "fb-shop1", signedIn: false, error: "log in" }));
    const outcome = await connectFacebookAction("shop1", { kind: "pair", cUser: "4242", xs: XS });
    expect(outcome).toMatchObject({ ok: false, detail: expect.stringMatching(/did not accept this sign-in/) });
    expect(sent().map((body) => body.op)).toEqual(["session", "check"]);
  });

  it("sends nothing when writes are off, the name is bad or the cookies are", async () => {
    config.writes = false;
    expect(await connectFacebookAction("shop1", { kind: "pair", cUser: "4242", xs: XS })).toMatchObject({ ok: false, detail: "The console is in read-only mode." });
    config.writes = true;
    expect((await connectFacebookAction("Shop One!", { kind: "pair", cUser: "4242", xs: XS })).ok).toBe(false);
    expect((await connectFacebookAction("shop1", { kind: "pair", cUser: "4242", xs: "" })).ok).toBe(false);
    expect((await checkFacebookAction("default")).ok).toBe(false);
    expect((await disconnectFacebookAction("../fb-x")).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves the display index freshness alongside account status", async () => {
    const sync = { stale: true, state: "stale", revision: "1", syncedAt: "2026-12-15T00:00:00Z" };
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true, status: 200, lines: [], sync }));
    expect(await loadFacebookLines()).toEqual({ availability: "on", lines: [], sync });
  });

  it("reads Facebook as off rather than failing the page", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 503, error: "Facebook groups are not enabled on this bot." }, { status: 503 }));
    expect(await loadFacebookLines()).toEqual({ availability: "off", lines: [] });
  });
});
