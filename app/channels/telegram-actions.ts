"use server";

import QRCode from "qrcode";
import { revalidatePath } from "next/cache";
import { requireOperator, auditActor } from "@/src/lib/auth";
import { writeDenial } from "@/src/lib/workspace-guard";
import { WRITES_ENABLED } from "@/src/config";
import { TelegramApiError, checkTelegramLines, telegramRequest } from "@/src/lib/telegram-client";
import { channelSync } from "@/src/lib/channel-types";
import {
  TELEGRAM_LINE_ID, TELEGRAM_LINE_NAME, normaliseTelegramPhone, type TelegramLinesView,
} from "@/src/lib/telegram-types";
import { READ_ONLY_OUTCOME, type WriteOutcome } from "@/src/lib/write-outcome";

/**
 * The Channels page's Telegram accounts. Each is a line `tg-<name>` on the
 * workspace's bot, signed in on the bot itself: the phone number, then the code
 * Telegram sends, then the two-step password if the account has one. Guarded
 * here as well as in the UI: a server action is a reachable POST whether or
 * not a button is rendered.
 *
 * The code and password go to the bot and nowhere else: never logged, stored
 * or sent back to the browser.
 */

export type TelegramOutcome =
  | { ok: true; message: string }
  | { ok: false; detail: string };

/** Where a sign-in stands after a step. */
export type TelegramSignInOutcome =
  | { ok: true; step: "qr"; line: string; attemptId: string; qrDataUrl: string; expiresAt: number }
  /** `next` is how a resend would send the code ("by SMS"), or null when there is no other way;
   *  `wait` is the seconds Telegram wants before a resend. */
  | { ok: true; step: "code"; line: string; message: string; next: string | null; wait: number | null }
  | { ok: true; step: "password"; line: string; hint: string | null }
  | { ok: true; step: "done"; line: string; message: string }
  | { ok: false; detail: string };

function refresh() {
  revalidatePath("/channels");
  revalidatePath("/groups", "layout");
  revalidatePath("/campaigns", "layout");
  revalidatePath("/");
}

function failed(error: unknown): { ok: false; detail: string } {
  if (error instanceof TelegramApiError) return { ok: false, detail: error.message };
  throw error;
}

async function guard(): Promise<{ actor: string } | WriteOutcome> {
  const operator = await requireOperator();
  if (!WRITES_ENABLED) return READ_ONLY_OUTCOME;
  const denied = await writeDenial(operator, "lines");
  if (denied) return denied;
  return { actor: auditActor(operator) };
}

function asFailure(outcome: WriteOutcome): { ok: false; detail: string } {
  return { ok: false, detail: outcome.ok ? "Not allowed." : outcome.detail };
}

const validLine = (line: unknown): line is string => typeof line === "string" && TELEGRAM_LINE_ID.test(line);

export async function loadTelegramLines(): Promise<TelegramLinesView> {
  await requireOperator();
  try {
    const body = await telegramRequest({ op: "lines" });
    return { availability: "on", lines: checkTelegramLines(body), ...channelSync(body) };
  } catch (error) {
    if (error instanceof TelegramApiError) {
      if (error.availability) return { availability: error.availability, lines: [] };
      return { availability: "error", lines: [], detail: error.message };
    }
    throw error;
  }
}

/** Step one: Telegram sends a code to the account (usually in the Telegram app). */
export async function startTelegramSignInAction(name: string, phone: string, reconnect = false): Promise<TelegramSignInOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (typeof reconnect !== "boolean") return { ok: false, detail: "Invalid Telegram sign-in mode." };
  const lineName = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (!TELEGRAM_LINE_NAME.test(lineName)) {
    return { ok: false, detail: "Name the account with lowercase letters, digits, - or _ (up to 40), starting with a letter or digit." };
  }
  const number = typeof phone === "string" ? normaliseTelegramPhone(phone) : null;
  if (!number) return { ok: false, detail: "Enter the account's phone number with its country code, like +263 77 123 4567." };
  try {
    const answer = await telegramRequest({ op: "login", name: lineName, phone: number, actor: allowed.actor, reconnect });
    return codeStep(`tg-${lineName}`, answer);
  } catch (error) { return failed(error); }
}

const validAttempt = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);

async function qrStep(line: string, answer: Record<string, unknown>): Promise<TelegramSignInOutcome> {
  if (answer.line !== line) return invalidSignIn();
  if (answer.step !== "qr_ready") return afterStep(line, answer, true);
  if (!validAttempt(answer.attemptId) || typeof answer.url !== "string"
      || !/^tg:\/\/login\?token=[A-Za-z0-9_-]{1,1024}$/.test(answer.url)
      || typeof answer.expiresAt !== "number" || !Number.isSafeInteger(answer.expiresAt) || answer.expiresAt <= 0) return invalidSignIn();
  return { ok: true, step: "qr", line, attemptId: answer.attemptId,
    qrDataUrl: await QRCode.toDataURL(answer.url, { width: 280, margin: 4 }), expiresAt: answer.expiresAt };
}

export async function startTelegramQrAction(name: string, reconnect = false): Promise<TelegramSignInOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  const lineName = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (!TELEGRAM_LINE_NAME.test(lineName) || typeof reconnect !== "boolean") return { ok: false, detail: "Enter a valid Telegram account name." };
  try {
    return await qrStep(`tg-${lineName}`, await telegramRequest({ op: "qr_start", name: lineName, reconnect, actor: allowed.actor }));
  } catch (error) { return failed(error); }
}

export async function pollTelegramQrAction(line: string, attemptId: string): Promise<TelegramSignInOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line) || !validAttempt(attemptId)) return invalidSignIn();
  try {
    const answer = await telegramRequest({ op: "qr_poll", line, attemptId, actor: allowed.actor });
    if (answer.step === "qr_ready" && answer.attemptId !== attemptId) return invalidSignIn();
    return await qrStep(line, answer);
  } catch (error) { return failed(error); }
}

export async function cancelTelegramQrAction(line: string, attemptId: string): Promise<TelegramOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line) || !validAttempt(attemptId)) return { ok: false, detail: "No valid QR sign-in was named." };
  try {
    await telegramRequest({ op: "qr_cancel", line, attemptId, actor: allowed.actor });
    return { ok: true, message: "QR sign-in cancelled." };
  } catch (error) { return failed(error); }
}

/** The code didn't arrive: Telegram sends a new one the next way it offers (usually SMS or a call). */
export async function resendTelegramCodeAction(line: string): Promise<TelegramSignInOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Telegram account was named." };
  try {
    return codeStep(line, await telegramRequest({ op: "resend", line, actor: allowed.actor }));
  } catch (error) { return failed(error); }
}

/** Where Telegram says it sent a code, as the rest of "Telegram sent a code …". */
const SENT: Record<string, string> = {
  app: "as a message in the Telegram app. Open the chat named Telegram (blue tick) on the account's phone or computer",
  sms: "by SMS", sms_word: "by SMS", sms_phrase: "by SMS", firebase: "by SMS",
  call: "by a phone call that reads it out",
  missed_call: "as a missed call: the code is the last digits of the number that called",
  flash_call: "as a missed call: the code is the last digits of the number that called",
  email: "to the account's login email",
  fragment: "to the number's Fragment account (fragment.com)",
};
/** How a resend would send it, for "Send it … instead". */
const NEXT: Record<string, string> = {
  sms: "by SMS", call: "by phone call", missed_call: "by missed call", flash_call: "by missed call", fragment: "via Fragment",
};

function codeStep(line: string, answer: Record<string, unknown>): TelegramSignInOutcome {
  if (answer.line !== line || answer.step !== "code_sent") return invalidSignIn();
  const delivery = typeof answer.delivery === "string" ? answer.delivery : "";
  if (delivery === "email_required") {
    return { ok: false, detail: "Telegram wants this account to have a login email before it sends a code to a new app. "
      + "In the Telegram app, add one under Settings → Privacy and Security → Login Email, then connect again." };
  }
  const next = typeof answer.nextDelivery === "string" && answer.nextDelivery !== "none"
    ? NEXT[answer.nextDelivery] ?? "another way" : null;
  const wait = typeof answer.timeout === "number" && Number.isFinite(answer.timeout) && answer.timeout > 0
    ? Math.min(Math.round(answer.timeout), 600) : null;
  return { ok: true, step: "code", line, message: `Telegram reports sending a code ${SENT[delivery] ?? "to your account"}.`, next, wait };
}

/**
 * Where the bot's answer leaves the sign-in. A finished sign-in does not read
 * the account's chats here: that can take minutes, and with the code step it
 * could outlast the page's 300 s. The band calls refreshTelegramAction next.
 */
function invalidSignIn(): { ok: false; detail: string } {
  return { ok: false, detail: "Your bot returned an invalid Telegram sign-in response." };
}

function afterStep(line: string, answer: Record<string, unknown>, allowPassword: boolean): TelegramSignInOutcome {
  if (answer.line !== line) return invalidSignIn();
  if (allowPassword && answer.step === "password_needed") {
    return { ok: true, step: "password", line, hint: typeof answer.hint === "string" ? answer.hint.slice(0, 100) : null };
  }
  if (answer.step !== "signed_in") return invalidSignIn();
  refresh();
  return { ok: true, step: "done", line, message: `Connected ${line}.` };
}

/** Step two: the code. Finishes the sign-in, or asks for the two-step password. */
export async function submitTelegramCodeAction(line: string, code: string): Promise<TelegramSignInOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Telegram account was named." };
  const digits = typeof code === "string" ? code.replace(/[\s-]/g, "") : "";
  if (!/^[0-9]{4,8}$/.test(digits)) return { ok: false, detail: "The code is the 5 digits Telegram sent." };
  try {
    return afterStep(line, await telegramRequest({ op: "code", line, code: digits, actor: allowed.actor }), true);
  } catch (error) { return failed(error); }
}

/** Step three, for accounts with two-step verification. */
export async function submitTelegramPasswordAction(line: string, password: string, attemptId?: string): Promise<TelegramSignInOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Telegram account was named." };
  if (attemptId !== undefined && !validAttempt(attemptId)) return invalidSignIn();
  if (typeof password !== "string" || !password || password.length > 256) return { ok: false, detail: "Enter the two-step verification password." };
  try {
    return afterStep(line, await telegramRequest({ op: "password", line, password, actor: allowed.actor, ...(attemptId ? { attemptId } : {}) }), false);
  } catch (error) { return failed(error); }
}

export async function checkTelegramAction(line: string): Promise<TelegramOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Telegram account was named." };
  try {
    const answer = await telegramRequest({ op: "check", line });
    refresh();
    return answer.signedIn === true
      ? { ok: true, message: `${line} is signed in to Telegram.` }
      : { ok: false, detail: `${line} is signed out. Reconnect it.` };
  } catch (error) { refresh(); return failed(error); }
}

export async function refreshTelegramAction(line: string): Promise<TelegramOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Telegram account was named." };
  try {
    const answer = await telegramRequest({ op: "refresh", line });
    refresh();
    const count = typeof answer.groupCount === "number" ? answer.groupCount : 0;
    return { ok: true, message: `${line}: ${count === 1 ? "1 chat" : `${count} chats`} it can post in.` };
  } catch (error) { refresh(); return failed(error); }
}

export async function disconnectTelegramAction(line: string): Promise<TelegramOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Telegram account was named." };
  try {
    await telegramRequest({ op: "remove", line });
  } catch (error) { return failed(error); }
  refresh();
  return { ok: true, message: `${line} is disconnected and signed out on Telegram. Its chats stop posting until you reconnect it.` };
}
