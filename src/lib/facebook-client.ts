import { BotUnavailableError } from "./bot-errors";
import { botTarget, type BotTarget } from "./workspace";
import { FACEBOOK_LINE_ID, type FacebookGroupRow, type FacebookLine } from "./facebook-types";
import type { FacebookStorageState } from "@/src/domains/facebook-cookies";

/**
 * The workspace bot's Facebook route, `POST /internal/console/facebook`
 * (genaebot: workspace/bin/console-facebook). Every operation is one JSON
 * request. `check` and `refresh` open Chromium on the bot, so they get minutes,
 * not seconds.
 */
export class FacebookApiError extends Error {
  constructor(readonly status: number, message: string, readonly availability?: "off" | "unsupported") { super(message); }
}

type Op =
  | { op: "lines" }
  | { op: "check" | "refresh" | "groups" | "remove"; line: string }
  | { op: "session"; name: string; storageState: FacebookStorageState; actor: string };

const TIMEOUT_MS: Record<Op["op"], number> = {
  lines: 10_000, groups: 10_000, session: 60_000, remove: 60_000, check: 300_000, refresh: 300_000,
};

export const FACEBOOK_OFF = "Facebook posting isn't turned on for your bot.";
export const FACEBOOK_UNSUPPORTED = "Your bot's version can't post to Facebook yet. Update the bot to connect Facebook accounts.";
const BUSY = "This Facebook account is busy: a campaign is posting with it, or another check is running. Try again in a few minutes.";

export async function facebookRequest(request: Op, explicit?: BotTarget): Promise<Record<string, unknown>> {
  let target: BotTarget;
  try { target = explicit ?? await botTarget(); }
  catch (error) {
    if (error instanceof BotUnavailableError) throw new FacebookApiError(error.status === 409 ? 409 : 503, error.detail);
    throw error;
  }
  let response: Response;
  try {
    response = await fetch(`${target.baseUrl}/internal/console/facebook`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${target.token}` },
      body: JSON.stringify(request),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS[request.op]),
    });
  } catch {
    throw new FacebookApiError(503, request.op === "check" || request.op === "refresh"
      ? "Your bot didn't answer in time. Facebook may be slow; refresh the page to see whether it finished."
      : "Could not reach your bot. Try again shortly.");
  }
  if (response.status === 401 || response.status === 403) {
    throw new FacebookApiError(502, "Your bot rejected the console's credentials. Check its CONSOLE_API_TOKEN matches this workspace.");
  }
  let value: unknown = null;
  try { value = await response.json(); } catch { /* judged below */ }
  const body = (value && typeof value === "object" && !Array.isArray(value) ? value : null) as Record<string, unknown> | null;
  // console-facebook always answers {ok, status, ...}. Anything else on a 404
  // or 405 is the API's own "no such route": a bot from before Facebook lines.
  if (!body || typeof body.ok !== "boolean") {
    if (response.status === 404 || response.status === 405) throw new FacebookApiError(404, FACEBOOK_UNSUPPORTED, "unsupported");
    throw new FacebookApiError(502, "Your bot returned an invalid response.");
  }
  const detail = typeof body.error === "string" ? body.error.slice(0, 400) : "";
  if (!response.ok || body.ok !== true) {
    if (response.status === 503 && /not enabled/i.test(detail)) throw new FacebookApiError(503, FACEBOOK_OFF, "off");
    if (response.status === 409 && /busy/i.test(detail)) throw new FacebookApiError(409, BUSY);
    if (response.status === 409 && /has no session/i.test(detail)) {
      throw new FacebookApiError(409, "This account isn't connected to your bot. Use Reconnect to sign it in again.");
    }
    const status = [400, 404, 409, 503].includes(response.status) ? response.status : 502;
    throw new FacebookApiError(status, detail || "Your bot couldn't complete this Facebook action. Try again.");
  }
  return body;
}

const stamp = (value: unknown) => value === null || value === undefined || typeof value === "string" && Number.isFinite(Date.parse(value));
const text = (value: unknown, max = 400) => value === null || value === undefined || typeof value === "string" && value.length <= max;

export function checkFacebookLines(body: Record<string, unknown>): FacebookLine[] {
  const lines = body.lines;
  if (!Array.isArray(lines) || lines.some((raw) => {
    const l = raw as Record<string, unknown>;
    return !l || typeof l.line !== "string" || !FACEBOOK_LINE_ID.test(l.line) || typeof l.name !== "string" ||
      !text(l.facebookUserId, 32) || typeof l.hasSession !== "boolean" || typeof l.signedIn !== "boolean" ||
      !stamp(l.checkedAt) || !text(l.error, 2000) || !stamp(l.groupsRefreshedAt) ||
      !Number.isSafeInteger(l.groupCount) || (l.groupCount as number) < 0;
  })) throw new FacebookApiError(502, "Your bot returned incomplete Facebook account status. Update the bot.");
  return (lines as Record<string, unknown>[]).map((l) => ({
    line: l.line as string, name: l.name as string, facebookUserId: (l.facebookUserId as string | null) ?? null,
    hasSession: l.hasSession as boolean, signedIn: l.signedIn as boolean, checkedAt: (l.checkedAt as string | null) ?? null,
    error: (l.error as string | null) ?? null, groupsRefreshedAt: (l.groupsRefreshedAt as string | null) ?? null,
    groupCount: l.groupCount as number,
  }));
}

export function checkFacebookGroups(body: Record<string, unknown>): FacebookGroupRow[] {
  const groups = body.groups;
  if (!Array.isArray(groups) || groups.some((raw) => {
    const g = raw as Record<string, unknown>;
    return !g || typeof g.jid !== "string" || !g.jid.endsWith("@facebook") || typeof g.id !== "string" ||
      !text(g.name, 300) || !text(g.url, 500) || typeof g.saved !== "boolean";
  })) throw new FacebookApiError(502, "Your bot returned an incomplete Facebook group list. Update the bot.");
  return (groups as Record<string, unknown>[]).map((g) => ({
    jid: g.jid as string, id: g.id as string, name: (g.name as string | null) ?? g.id as string,
    url: (g.url as string | null) ?? null, saved: g.saved as boolean,
  }));
}
