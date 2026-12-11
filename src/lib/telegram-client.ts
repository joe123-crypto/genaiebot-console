import { BotUnavailableError } from "./bot-errors";
import { botTarget, type BotTarget } from "./workspace";
import { TELEGRAM_LINE_ID, type TelegramLine } from "./telegram-types";

/**
 * The workspace bot's Telegram route, `POST /internal/console/telegram`
 * (genaebot: workspace/bin/console-telegram). Every operation is one JSON
 * request. Signing in is three of them -- `login` sends the code, `code` and
 * `password` finish it -- and the bot keeps the half-done sign-in in between.
 * The two-step password is passed through to the bot and kept nowhere.
 */
export class TelegramApiError extends Error {
  constructor(readonly status: number, message: string, readonly availability?: "off" | "unsupported") { super(message); }
}

type Op =
  | { op: "lines" }
  | { op: "check" | "refresh" | "groups" | "remove"; line: string }
  | { op: "login"; name: string; phone: string; actor: string; reconnect: boolean }
  | { op: "qr_start"; name: string; actor: string; reconnect: boolean }
  | { op: "qr_poll" | "qr_cancel"; line: string; actor: string; attemptId: string }
  | { op: "resend"; line: string; actor: string }
  | { op: "code"; line: string; code: string; actor: string }
  | { op: "password"; line: string; password: string; actor: string; attemptId?: string };

const TIMEOUT_MS: Record<Op["op"], number> = {
  // code/password: the bot gives Telegram 60 s, then may write the line (60 s more).
  qr_start: 75_000, qr_poll: 150_000, qr_cancel: 75_000, lines: 10_000, groups: 10_000, login: 75_000, resend: 75_000, code: 150_000, password: 150_000, remove: 75_000, check: 75_000, refresh: 240_000,
};

export const TELEGRAM_OFF = "Telegram posting isn't turned on for your bot.";
export const TELEGRAM_UNSUPPORTED = "Your bot's version can't post to Telegram yet. Update the bot to connect Telegram accounts.";
const BUSY = "This Telegram account is busy: a campaign is posting with it, or another check is running. Try again in a few minutes.";

export async function telegramRequest(request: Op, explicit?: BotTarget): Promise<Record<string, unknown>> {
  let target: BotTarget;
  try { target = explicit ?? await botTarget(); }
  catch (error) {
    if (error instanceof BotUnavailableError) throw new TelegramApiError(error.status === 409 ? 409 : 503, error.detail);
    throw error;
  }
  let response: Response;
  try {
    response = await fetch(`${target.baseUrl}/internal/console/telegram`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${target.token}` },
      body: JSON.stringify(request),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS[request.op]),
    });
  } catch {
    throw new TelegramApiError(503, request.op === "refresh"
      ? "Your bot didn't answer in time. Reading a large account's chats can be slow; refresh the page to see whether it finished."
      : "Could not reach your bot. Try again shortly.");
  }
  if (response.status === 401 || response.status === 403) {
    throw new TelegramApiError(502, "Your bot rejected the console's credentials. Check its CONSOLE_API_TOKEN matches this workspace.");
  }
  let value: unknown = null;
  try { value = await response.json(); } catch { /* judged below */ }
  const body = (value && typeof value === "object" && !Array.isArray(value) ? value : null) as Record<string, unknown> | null;
  // console-telegram always answers {ok, status, ...}. Anything else on a 404
  // or 405 is the API's own "no such route": a bot from before Telegram lines.
  if (!body || typeof body.ok !== "boolean") {
    if (response.status === 404 || response.status === 405) throw new TelegramApiError(404, TELEGRAM_UNSUPPORTED, "unsupported");
    throw new TelegramApiError(502, "Your bot returned an invalid response.");
  }
  const detail = typeof body.error === "string" ? body.error.slice(0, 400) : "";
  if (!response.ok || body.ok !== true) {
    if (response.status === 503 && /not enabled/i.test(detail)) throw new TelegramApiError(503, TELEGRAM_OFF, "off");
    if (response.status === 409 && /busy/i.test(detail)) throw new TelegramApiError(409, BUSY);
    if (response.status === 409 && /has no session/i.test(detail)) {
      throw new TelegramApiError(409, "This account isn't connected to your bot. Use Reconnect to sign it in again.");
    }
    const status = [400, 404, 409, 429, 503].includes(response.status) ? response.status : 502;
    const message = detail === "This Telegram line already exists. Use Reconnect."
      ? "This Telegram account already exists. Use Reconnect."
      : detail === "This Telegram line does not exist. Use Connect."
        ? "This Telegram account does not exist. Use Connect."
        : detail === "Another operator is signing in to this Telegram line."
          ? "Another operator is signing in to this Telegram account."
          : status === 400 && request.op.startsWith("qr_") && /^op must be one of/.test(detail)
            ? "Your bot needs an update before it can connect Telegram by QR code. Use a phone code or update the bot."
          : status === 409 && request.op.startsWith("qr_")
            ? "This QR sign-in expired or is no longer current. Close it and show a new QR code."
          : status === 400 && request.op === "resend" && /^op must be one of/.test(detail)
            ? "Your bot needs an update before it can send the code another way."
          : (status === 400 || status === 429) && (request.op === "login" || request.op === "resend") && detail
            // The bot's own words for a refused code request, from a fixed list
            // ("Telegram has no other way left to send the code...").
            ? detail
          : status === 400 && request.op === "code"
            ? "Telegram did not accept the code. Check it or start sign-in again."
            : status === 400 && request.op === "password"
              ? "Telegram did not accept the password. Check it or start sign-in again."
              : status === 429
                ? "Telegram is limiting this account. Try again later."
                : "Your bot couldn't complete this Telegram action. Try again.";
    throw new TelegramApiError(status, message);
  }
  return body;
}

const stamp = (value: unknown) => value === null || value === undefined || typeof value === "string" && Number.isFinite(Date.parse(value));
const text = (value: unknown, max = 400) => value === null || value === undefined || typeof value === "string" && value.length <= max;

export function checkTelegramLines(body: Record<string, unknown>): TelegramLine[] {
  const lines = body.lines;
  if (!Array.isArray(lines) || lines.some((raw) => {
    const l = raw as Record<string, unknown>;
    return !l || typeof l.line !== "string" || !TELEGRAM_LINE_ID.test(l.line) || typeof l.name !== "string" ||
      !text(l.telegramUserId, 32) || !text(l.phone, 32) || typeof l.hasSession !== "boolean" || typeof l.signedIn !== "boolean" ||
      !stamp(l.checkedAt) || !text(l.error, 2000) || !stamp(l.groupsRefreshedAt) ||
      !Number.isSafeInteger(l.groupCount) || (l.groupCount as number) < 0;
  })) throw new TelegramApiError(502, "Your bot returned incomplete Telegram account status. Update the bot.");
  return (lines as Record<string, unknown>[]).map((l) => ({
    line: l.line as string, name: l.name as string, telegramUserId: (l.telegramUserId as string | null) ?? null,
    phone: (l.phone as string | null) ?? null, hasSession: l.hasSession as boolean, signedIn: l.signedIn as boolean,
    checkedAt: (l.checkedAt as string | null) ?? null, error: l.error ? "Telegram could not verify the account." : null,
    groupsRefreshedAt: (l.groupsRefreshedAt as string | null) ?? null, groupCount: l.groupCount as number,
  }));
}
