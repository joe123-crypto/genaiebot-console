import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TELEGRAM_OFF, TELEGRAM_UNSUPPORTED, TelegramApiError, checkTelegramLines, telegramRequest } from "@/src/lib/telegram-client";
import { normaliseTelegramPhone } from "@/src/lib/telegram-types";

const target = { baseUrl: "https://bot.example", token: "t".repeat(43), workspaceId: "wz_test12" };
const fetchMock = vi.fn<typeof fetch>();
const line = { line: "tg-shop1", name: "shop1", telegramUserId: "777", phone: "+263771111111", hasSession: true, signedIn: true,
  checkedAt: "2026-12-10T08:00:00Z", error: null, groupsRefreshedAt: "2026-12-10T08:01:00Z", groupCount: 12 };

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

async function failure(promise: Promise<unknown>) {
  try { await promise; } catch (error) { return error as TelegramApiError; }
  throw new Error("expected a failure");
}

describe("the bot's Telegram route", () => {
  it("posts one operation with the workspace token", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ lines: [line], ok: true, status: 200 }));
    expect(checkTelegramLines(await telegramRequest({ op: "lines" }, target))).toEqual([line]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(init?.redirect).toBe("error");
    expect(url).toBe("https://bot.example/internal/console/telegram");
    expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${target.token}`);
    expect(JSON.parse(String(init?.body))).toEqual({ op: "lines" });
  });

  it("tells Telegram switched off, an old bot, a wrong code and a busy line apart", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 503, error: "Telegram groups are not enabled on this bot." }, { status: 503 }));
    expect(await failure(telegramRequest({ op: "lines" }, target))).toMatchObject({ availability: "off", message: TELEGRAM_OFF });
    fetchMock.mockResolvedValueOnce(Response.json({ error: "not found" }, { status: 404 }));
    expect(await failure(telegramRequest({ op: "lines" }, target))).toMatchObject({ availability: "unsupported", message: TELEGRAM_UNSUPPORTED });
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 400, error: "That code is not right." }, { status: 400 }));
    expect(await failure(telegramRequest({ op: "code", line: "tg-shop1", code: "11111", actor: "a" }, target)))
      .toMatchObject({ status: 400, message: "Telegram did not accept the code. Check it or start sign-in again." });
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 409, error: "tg-shop1 is busy posting or being checked; try again in a few minutes." }, { status: 409 }));
    expect((await failure(telegramRequest({ op: "check", line: "tg-shop1" }, target))).message).toMatch(/busy: a campaign is posting/);
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, status: 429, error: "Telegram is limiting this account: PEER_FLOOD" }, { status: 429 }));
    expect(await failure(telegramRequest({ op: "refresh", line: "tg-shop1" }, target))).toMatchObject({ status: 429 });
  });

  it("keeps raw account diagnostics off the client", () => {
    expect(checkTelegramLines({ lines: [{ ...line, error: "private upstream detail" }] })[0].error)
      .toBe("Telegram could not verify the account.");
  });

  it("refuses an answer it cannot trust", () => {
    expect(() => checkTelegramLines({ lines: [{ ...line, line: "fb-shop1" }] })).toThrow(/incomplete Telegram account status/);
    expect(() => checkTelegramLines({ lines: [{ ...line, groupCount: 1.5 }] })).toThrow(TelegramApiError);
  });

  it("reads phone numbers the way the bot will", () => {
    expect(normaliseTelegramPhone("+263 77 111-1111")).toBe("+263771111111");
    expect(normaliseTelegramPhone("00263771111111")).toBe("+263771111111");
    expect(normaliseTelegramPhone("0771111111")).toBeNull();
  });
});
