"use server";

import { revalidatePath } from "next/cache";
import { requireOperator, auditActor } from "@/src/lib/auth";
import { writeDenial } from "@/src/lib/workspace-guard";
import { WRITES_ENABLED } from "@/src/config";
import { FacebookApiError, checkFacebookLines, facebookRequest } from "@/src/lib/facebook-client";
import { channelSync } from "@/src/lib/channel-types";
import { FACEBOOK_LINE_ID, type FacebookLinesView } from "@/src/lib/facebook-types";
import { FACEBOOK_LINE_NAME, parseFacebookCookies, type CookieInput } from "@/src/domains/facebook-cookies";
import { READ_ONLY_OUTCOME, type WriteOutcome } from "@/src/lib/write-outcome";

/**
 * The Channels page's Facebook accounts. Each is a line `fb-<name>` on the
 * workspace's bot. Guarded here as well as in the UI: a server action is a
 * reachable POST whether or not a button is rendered.
 *
 * Pasted cookies are a Facebook sign-in. They go to the bot, which keeps them
 * on its volume, and nowhere else: never logged, stored in Firestore, or sent
 * back to the browser.
 */

export type FacebookOutcome =
  | { ok: true; message: string }
  | { ok: false; detail: string };

function refresh() {
  revalidatePath("/channels");
  revalidatePath("/groups", "layout");
  revalidatePath("/campaigns", "layout");
  revalidatePath("/");
}

function failed(error: unknown): { ok: false; detail: string } {
  if (error instanceof FacebookApiError) return { ok: false, detail: error.message };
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

const validLine = (line: unknown): line is string => typeof line === "string" && FACEBOOK_LINE_ID.test(line);

export async function loadFacebookLines(): Promise<FacebookLinesView> {
  await requireOperator();
  try {
    const body = await facebookRequest({ op: "lines" });
    return { availability: "on", lines: checkFacebookLines(body), ...channelSync(body) };
  } catch (error) {
    if (error instanceof FacebookApiError) {
      if (error.availability) return { availability: error.availability, lines: [] };
      return { availability: "error", lines: [], detail: error.message };
    }
    throw error;
  }
}

/**
 * Hand a Facebook sign-in to the bot, then prove it works and read the
 * account's groups. Three steps because the bot stores what it is given: only
 * Facebook can say whether the cookies still sign in.
 */
export async function connectFacebookAction(name: string, input: CookieInput): Promise<FacebookOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  const lineName = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (!FACEBOOK_LINE_NAME.test(lineName)) {
    return { ok: false, detail: "Name the account with lowercase letters, digits, - or _ (up to 40), starting with a letter or digit." };
  }
  if (!input || typeof input !== "object" ||
      !(input.kind === "pair" && typeof input.cUser === "string" && typeof input.xs === "string" ||
        input.kind === "paste" && typeof input.text === "string")) {
    return { ok: false, detail: "The cookies could not be read." };
  }
  const parsed = parseFacebookCookies(input);
  if (!parsed.ok) return { ok: false, detail: parsed.error };
  let line: string;
  try {
    const stored = await facebookRequest({ op: "session", name: lineName, storageState: parsed.state, actor: allowed.actor });
    line = typeof stored.line === "string" ? stored.line : `fb-${lineName}`;
  } catch (error) { return failed(error); }
  refresh();
  try {
    const checked = await facebookRequest({ op: "check", line });
    if (checked.signedIn !== true) {
      refresh();
      return { ok: false, detail: "Facebook did not accept this sign-in. Sign in to facebook.com again, copy fresh cookies, and reconnect. Don't log out of that browser afterwards." };
    }
    const refreshed = await facebookRequest({ op: "refresh", line });
    refresh();
    const count = typeof refreshed.groupCount === "number" ? refreshed.groupCount : 0;
    return { ok: true, message: `Connected ${line} as Facebook user ${parsed.userId}. ${count === 1 ? "1 group" : `${count} groups`} found.` };
  } catch (error) {
    refresh();
    // The session is stored either way; say what is left to do.
    const detail = error instanceof FacebookApiError ? error.message : null;
    if (detail === null) throw error;
    return { ok: false, detail: `The account was saved, but checking it failed: ${detail} Use Check sign-in to try again.` };
  }
}

export async function checkFacebookAction(line: string): Promise<FacebookOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Facebook account was named." };
  try {
    const answer = await facebookRequest({ op: "check", line });
    refresh();
    return answer.signedIn === true
      ? { ok: true, message: `${line} is signed in to Facebook.` }
      : { ok: false, detail: `${line} is signed out${typeof answer.error === "string" ? `: ${answer.error}` : "."} Reconnect it with fresh cookies.` };
  } catch (error) { refresh(); return failed(error); }
}

export async function refreshFacebookAction(line: string): Promise<FacebookOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Facebook account was named." };
  try {
    const answer = await facebookRequest({ op: "refresh", line });
    refresh();
    const count = typeof answer.groupCount === "number" ? answer.groupCount : 0;
    return { ok: true, message: `${line}: ${count === 1 ? "1 group" : `${count} groups`} found.` };
  } catch (error) { refresh(); return failed(error); }
}

export async function disconnectFacebookAction(line: string): Promise<FacebookOutcome> {
  const allowed = await guard();
  if (!("actor" in allowed)) return asFailure(allowed);
  if (!validLine(line)) return { ok: false, detail: "No valid Facebook account was named." };
  try {
    await facebookRequest({ op: "remove", line });
  } catch (error) { return failed(error); }
  refresh();
  return { ok: true, message: `${line} is disconnected. Its groups stop posting until you reconnect it.` };
}
