import { TEST_ACTOR } from "./auth-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ writes: true }));
vi.mock("@/src/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/config")>()),
  get WRITES_ENABLED() { return config.writes; },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import {
  checkTelegramAction, disconnectTelegramAction, loadTelegramLines, refreshTelegramAction, resendTelegramCodeAction,
  startTelegramSignInAction, submitTelegramCodeAction, submitTelegramPasswordAction,
  startTelegramQrAction, pollTelegramQrAction, cancelTelegramQrAction,
} from "@/app/channels/telegram-actions";

const fetchMock = vi.fn<typeof fetch>();
const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
const ok = (body: Record<string, unknown>) => Response.json({ ok: true, status: 200, ...body });

beforeEach(() => { config.writes = true; fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

describe("Telegram account actions", () => {
  it("preserves the display index freshness alongside account status", async () => {
    const sync = { stale: true, state: "stale", revision: "1", syncedAt: "2026-12-15T00:00:00Z" };
    fetchMock.mockResolvedValueOnce(ok({ lines: [], sync }));
    expect(await loadTelegramLines()).toEqual({ availability: "on", lines: [], sync });
  });

  it("signs in with phone and code, and leaves reading the chats to its own request", async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "code_sent", codeLength: 5, delivery: "app" }))
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "signed_in", telegramUserId: "777" }))
      .mockResolvedValueOnce(ok({ line: "tg-shop1", groupCount: 12 }));
    const started = await startTelegramSignInAction("Shop1", "+263 77 111 1111");
    expect(started).toMatchObject({ ok: true, step: "code", line: "tg-shop1", message: expect.stringMatching(/Telegram app/) });
    const done = await submitTelegramCodeAction("tg-shop1", "12 345");
    // No refresh in the same action: code (up to 150 s) plus a refresh (up to 240 s) would outlast the page's 300 s.
    expect(done).toEqual({ ok: true, step: "done", line: "tg-shop1", message: "Connected tg-shop1." });
    expect(await refreshTelegramAction("tg-shop1")).toEqual({ ok: true, message: "tg-shop1: 12 chats it can post in." });
    expect(sent()).toEqual([
      { op: "login", name: "shop1", phone: "+263771111111", actor: TEST_ACTOR, reconnect: false },
      { op: "code", line: "tg-shop1", code: "12345", actor: TEST_ACTOR },
      { op: "refresh", line: "tg-shop1" },
    ]);
  });

  it("says where the code went and sends it another way when asked", async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "code_sent", delivery: "app", nextDelivery: "sms", timeout: 60 }))
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "code_sent", delivery: "sms", nextDelivery: "none", timeout: null }));
    expect(await startTelegramSignInAction("shop1", "+263771111111")).toEqual({ ok: true, step: "code", line: "tg-shop1",
      message: expect.stringMatching(/chat named Telegram/), next: "by SMS", wait: 60 });
    expect(await resendTelegramCodeAction("tg-shop1")).toEqual({ ok: true, step: "code", line: "tg-shop1",
      message: "Telegram reports sending a code by SMS.", next: null, wait: null });
    expect(sent()[1]).toEqual({ op: "resend", line: "tg-shop1", actor: TEST_ACTOR });
    expect((await resendTelegramCodeAction("../tg-x")).ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("explains a login email Telegram requires, and the bot's reasons for refusing a code", async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "code_sent", delivery: "email_required", nextDelivery: "none" }))
      .mockResolvedValueOnce(Response.json({ ok: false, status: 400,
        error: "Telegram has no other way left to send the code. Start again later." }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ ok: false, status: 400, error: "op must be one of check, code." }, { status: 400 }));
    expect(await startTelegramSignInAction("shop1", "+263771111111")).toEqual({ ok: false,
      detail: expect.stringMatching(/Settings → Privacy and Security → Login Email/) });
    expect(await resendTelegramCodeAction("tg-shop1")).toEqual({ ok: false,
      detail: "Telegram has no other way left to send the code. Start again later." });
    expect(await resendTelegramCodeAction("tg-shop1")).toEqual({ ok: false,
      detail: "Your bot needs an update before it can send the code another way." });
  });

  it("asks for the two-step password with its hint, and never echoes it", async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "password_needed", hint: "pet" }))
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "signed_in", telegramUserId: "777" }))
      .mockResolvedValueOnce(ok({ line: "tg-shop1", groupCount: 1 }));
    expect(await submitTelegramCodeAction("tg-shop1", "12345")).toEqual({ ok: true, step: "password", line: "tg-shop1", hint: "pet" });
    const done = await submitTelegramPasswordAction("tg-shop1", "hunter2");
    expect(done).toMatchObject({ ok: true, step: "done", message: "Connected tg-shop1." });
    expect(sent()[1]).toEqual({ op: "password", line: "tg-shop1", password: "hunter2", actor: TEST_ACTOR });
    expect(JSON.stringify(done)).not.toContain("hunter2");
  });

  it("does not return a code echoed by the bot", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 400, error: "That code 11111 is not right." }, { status: 400 }));
    expect(await submitTelegramCodeAction("tg-shop1", "11111")).toEqual({ ok: false, detail: "Telegram did not accept the code. Check it or start sign-in again." });
  });

  it("sends an explicit reconnect and rejects inconsistent sign-in responses", async () => {
    fetchMock
      .mockResolvedValueOnce(ok({ line: "tg-other", step: "code_sent" }))
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "authorized" }))
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "password_needed" }));
    expect(await startTelegramSignInAction("shop1", "+263771111111", true)).toMatchObject({ ok: false });
    expect(sent()[0]).toMatchObject({ reconnect: true });
    expect(await submitTelegramCodeAction("tg-shop1", "12345")).toMatchObject({ ok: false });
    expect(await submitTelegramPasswordAction("tg-shop1", "test-password")).toMatchObject({ ok: false });
  });

  it("sends nothing when writes are off or the input is wrong", async () => {
    config.writes = false;
    expect(await startTelegramSignInAction("shop1", "+263771111111")).toMatchObject({ ok: false, detail: "The console is in read-only mode." });
    config.writes = true;
    expect((await startTelegramSignInAction("Shop One!", "+263771111111")).ok).toBe(false);
    expect((await startTelegramSignInAction("shop1", "0771111111")).ok).toBe(false);
    expect((await submitTelegramCodeAction("tg-shop1", "abc")).ok).toBe(false);
    expect((await submitTelegramPasswordAction("tg-shop1", "")).ok).toBe(false);
    expect((await checkTelegramAction("fb-shop1")).ok).toBe(false);
    expect((await disconnectTelegramAction("../tg-x")).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads Telegram as off rather than failing the page", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 503, error: "Telegram groups are not enabled on this bot." }, { status: 503 }));
    expect(await loadTelegramLines()).toEqual({ availability: "off", lines: [] });
  });
});

describe("Telegram QR server actions", () => {
  const attemptId = "a".repeat(32);
  const ready = () => ({ line: "tg-shop1", step: "qr_ready", attemptId, url: "tg://login?token=dGVzdA", expiresAt: Date.now() + 30_000 });
  it("renders QR locally, polls, and finishes without exposing the raw token or session", async () => {
    fetchMock.mockResolvedValueOnce(ok({ ...ready(), session: "private-session" }))
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "signed_in", telegramUserId: "777" }));
    const started = await startTelegramQrAction("Shop1");
    expect(started).toMatchObject({ ok: true, step: "qr", line: "tg-shop1", attemptId, qrDataUrl: expect.stringMatching(/^data:image\/png;base64,/) });
    expect(JSON.stringify(started)).not.toContain("tg://");
    expect(JSON.stringify(started)).not.toContain("private-session");
    expect(await pollTelegramQrAction("tg-shop1", attemptId)).toMatchObject({ ok: true, step: "done" });
    expect(sent()).toEqual([{ op: "qr_start", name: "shop1", reconnect: false, actor: TEST_ACTOR },
      { op: "qr_poll", line: "tg-shop1", attemptId, actor: TEST_ACTOR }]);
  });
  it("carries the attempt through the password and cancellation requests", async () => {
    fetchMock.mockResolvedValueOnce(ok({ line: "tg-shop1", step: "password_needed", hint: "pet" }))
      .mockResolvedValueOnce(ok({ line: "tg-shop1", step: "signed_in" })).mockResolvedValueOnce(ok({ cancelled: true }));
    expect(await pollTelegramQrAction("tg-shop1", attemptId)).toMatchObject({ ok: true, step: "password", hint: "pet" });
    await submitTelegramPasswordAction("tg-shop1", "secret", attemptId);
    await cancelTelegramQrAction("tg-shop1", attemptId);
    expect(sent()[1]).toMatchObject({ attemptId, op: "password" });
    expect(sent()[2]).toMatchObject({ attemptId, op: "qr_cancel" });
  });
  it("rejects expired or malformed tokens, stale attempts and old bots", async () => {
    for (const patch of [{ url: "https://evil.example" }, { expiresAt: -1 }, { attemptId: "bad" }]) {
      fetchMock.mockResolvedValueOnce(ok({ ...ready(), ...patch }));
      expect((await startTelegramQrAction("shop1")).ok).toBe(false);
    }
    fetchMock.mockResolvedValueOnce(ok({ ...ready(), expiresAt: Date.now() - 1 }));
    expect(await startTelegramQrAction("shop1")).toMatchObject({ ok: true, step: "qr" });
    fetchMock.mockResolvedValueOnce(ok({ ...ready(), attemptId: "b".repeat(32) }));
    expect((await pollTelegramQrAction("tg-shop1", attemptId)).ok).toBe(false);
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, error: "op must be one of login, code." }, { status: 400 }));
    expect(await startTelegramQrAction("shop1")).toEqual({ ok: false, detail: expect.stringMatching(/needs an update.*QR code/) });
    const count = fetchMock.mock.calls.length;
    expect((await pollTelegramQrAction("tg-shop1", "bad")).ok).toBe(false);
    expect((await startTelegramQrAction("../bad")).ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(count);
  });
  it("applies the write gate to every QR action", async () => {
    config.writes = false;
    expect((await startTelegramQrAction("shop1")).ok).toBe(false);
    expect((await pollTelegramQrAction("tg-shop1", attemptId)).ok).toBe(false);
    expect((await cancelTelegramQrAction("tg-shop1", attemptId)).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
