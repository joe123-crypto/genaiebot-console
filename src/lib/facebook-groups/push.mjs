// @ts-check
// Send a laptop browser session to a workspace's bot, where it becomes the
// Facebook line fb-<name> (genaebot: workspace/bin/console-facebook). The bot
// stores the session on its volume and posts campaigns with it from then on.
import { botOrigin, deriveBotToken } from "../../../scripts/workspace-admin.mjs";

/** The same rule as the bot's line names: fb-<name>, at most 40 characters after the prefix. */
export const LINE_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * @param {{ cookies?: Array<{ name: string, value: string, domain: string }> }} state
 * @returns {string} the Facebook user id the session is signed in as
 */
export function sessionUser(state) {
  const cookie = state?.cookies?.find((c) => c.name === "c_user" && /(^|\.)facebook\.com$/.test(c.domain.replace(/^\./, "")));
  if (!cookie?.value) throw new Error("This profile is not signed in to Facebook. Run `connect` for it first.");
  return cookie.value;
}

/**
 * Keeps only Facebook's own cookies and storage: the profile may hold other
 * sites' sign-ins, and none of them belong on the bot.
 *
 * @param {{ cookies?: any[], origins?: any[] }} state
 */
export function facebookOnly(state) {
  const ours = (/** @type {string} */ host) => /(^|\.)(facebook\.com|fbcdn\.net)$/.test(host.replace(/^\./, ""));
  return {
    cookies: (state.cookies ?? []).filter((c) => ours(c.domain)),
    origins: (state.origins ?? []).filter((o) => {
      try {
        return ours(new URL(o.origin).hostname);
      } catch {
        return false;
      }
    }),
  };
}

/**
 * POST the session to the bot. Returns the bot's answer; throws with the bot's
 * own error message when it refuses.
 *
 * @param {{ origin: string, workspaceId: string, name: string, storageState: any, actor?: string,
 *   fetchImpl?: typeof fetch, secret?: string, token?: string }} options
 *   `token` is the bot's own console token. Give it for a bot whose token is not
 *   derived from BOT_TOKEN_SECRET (the original gateway predates derived tokens);
 *   otherwise the workspace's token is derived.
 */
export async function pushSession({ origin, workspaceId, name, storageState, actor, fetchImpl = fetch, secret, token }) {
  if (!LINE_NAME.test(name)) throw new Error(`Line names are lower-case letters, digits, "-" and "_" (up to 40), not "${name}".`);
  const state = facebookOnly(storageState);
  sessionUser(state);
  const bearer = token || deriveBotToken(workspaceId, secret);
  const body = JSON.stringify({ op: "session", name, storageState: state, ...(actor ? { actor } : {}) });
  let response;
  try {
    response = await fetchImpl(`${botOrigin(origin)}/internal/console/facebook`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body,
      signal: AbortSignal.timeout(90_000),
    });
  } catch (error) {
    throw new Error(`Could not reach ${origin}: ${error instanceof Error ? error.message : error}`);
  }
  if (response.status === 401) throw new Error(`${origin} refused this workspace's token. A bot whose token is not derived from BOT_TOKEN_SECRET needs FBG_BOT_TOKEN set to its CONSOLE_API_TOKEN.`);
  if (response.status === 404) throw new Error(`${origin} has no Facebook route yet: its image predates Facebook lines.`);
  /** @type {any} */
  let answer = null;
  try {
    answer = await response.json();
  } catch {
    // reported below
  }
  if (!response.ok || !answer?.ok) {
    throw new Error(answer?.error ? `The bot refused: ${answer.error}` : `${origin} answered ${response.status}.`);
  }
  return answer;
}
