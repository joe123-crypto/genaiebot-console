"use server";

import { revalidatePath } from "next/cache";
import { requireOperator, auditActor } from "@/src/lib/auth";
import { writeDenial } from "@/src/lib/workspace-guard";
import { WRITES_ENABLED } from "@/src/config";
import { TelegramApiError, checkTelegramLines, telegramRequest } from "@/src/lib/telegram-client";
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
  | { ok: true; step: "code"; line: string; message: string }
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
    return { availability: "on", lines: checkTelegramLines(await telegramRequest({ op: "lines" })) };
  } catch (error) {
    if (error instanceof TelegramApiError) {
      if (error.availability) return { availability: error.availability, lines: [] };
      return { availability: "error", lines: [], detail: error.message };
    }
    throw error;
  }
}

/** Step one: Telegram sends a code to the account (usually in the Telegram app). */
export async function startTelegramSignInAction(name: string, phone: string): Promise<TelegramSignInOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  const lineName = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (!TELEGRAM_LINE_NAME.test(lineName)) {
    return { ok: false, detail: "Name the account with lowercase letters, digits, - or _ (up to 40), starting with a letter or digit." };
  }
  const number = typeof phone === "string" ? normaliseTelegramPhone(phone) : null;
  if (!number) return { ok: false, detail: "Enter the account's phone number with its country code, like +263 77 123 4567." };
  try {
    const answer = await telegramRequest({ op: "login", name: lineName, phone: number, actor: allowed.actor });
    const line = typeof answer.line === "string" ? answer.line : `tg-${lineName}`;
    const where = answer.delivery === "app" || answer.delivery === "App"
      ? "in the Telegram app on the account's phone or computer" : "by Telegram";
    return { ok: true, step: "code", line, message: `Telegram sent a code ${where}.` };
  } catch (error) { return failed(error); }
}

/** What happens once Telegram accepts the sign-in: read the chats it can post in. */
async function finished(line: string): Promise<TelegramSignInOutcome> {
  refresh();
  try {
    const refreshed = await telegramRequest({ op: "refresh", line });
    refresh();
    const count = typeof refreshed.groupCount === "number" ? refreshed.groupCount : 0;
    return { ok: true, step: "done", line, message: `Connected ${line}. ${count === 1 ? "1 chat" : `${count} chats`} it can post in.` };
  } catch (error) {
    const detail = error instanceof TelegramApiError ? error.message : null;
    if (detail === null) throw error;
    return { ok: true, step: "done", line, message: `Connected ${line}, but reading its chats failed: ${detail} Use Refresh chats to try again.` };
  }
}

function afterStep(line: string, answer: Record<string, unknown>): Promise<TelegramSignInOutcome> | TelegramSignInOutcome {
  if (answer.step === "password_needed") {
    return { ok: true, step: "password", line, hint: typeof answer.hint === "string" ? answer.hint.slice(0, 100) : null };
  }
  return finished(line);
}

/** Step two: the code. Finishes the sign-in, or asks for the two-step password. */
export async function submitTelegramCodeAction(line: string, code: string): Promise<TelegramSignInOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Telegram account was named." };
  const digits = typeof code === "string" ? code.replace(/[\s-]/g, "") : "";
  if (!/^[0-9]{4,8}$/.test(digits)) return { ok: false, detail: "The code is the 5 digits Telegram sent." };
  try {
    return await afterStep(line, await telegramRequest({ op: "code", line, code: digits, actor: allowed.actor }));
  } catch (error) { return failed(error); }
}

/** Step three, for accounts with two-step verification. */
export async function submitTelegramPasswordAction(line: string, password: string): Promise<TelegramSignInOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Telegram account was named." };
  if (typeof password !== "string" || !password || password.length > 256) return { ok: false, detail: "Enter the two-step verification password." };
  try {
    return await afterStep(line, await telegramRequest({ op: "password", line, password, actor: allowed.actor }));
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
      : { ok: false, detail: `${line} is signed out${typeof answer.error === "string" ? `: ${answer.error}` : "."} Reconnect it.` };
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
