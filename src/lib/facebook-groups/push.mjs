// @ts-check
// Send a laptop browser session to a workspace's bot, where it becomes the
// Facebook line fb-<name> (genaebot: workspace/bin/console-facebook). The bot
// stores the session on its volume and posts campaigns with it from then on.
import { botOrigin, deriveBotToken } from "../../../scripts/workspace-admin.mjs";
import { LINE_NAME, facebookOnly, sessionUser } from "./session.mjs";

export { LINE_NAME, facebookOnly, sessionUser } from "./session.mjs";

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
