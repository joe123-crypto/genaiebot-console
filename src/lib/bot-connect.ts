import "server-only";
import { checkAccounts } from "./account-client";
import { firestoreAdmin } from "./firebase-admin";
import { startTrial } from "@/src/domains/subscription.mjs";
import { requireSubscription } from "./subscription-access";
import { adminAccountUid } from "./admin-account";
import {
  botOrigin,
  botServesWorkspace,
  deriveBotToken,
  forgetCachedWorkspaces,
  type Workspace,
} from "./workspace";

/**
 * Pointing a workspace at a bot.
 *
 * The same handshake `scripts/workspace-admin.mjs connect-bot` performs, because
 * a bot created from the console has to pass it too. The registry is only
 * written after the bot itself has answered: it must accept the workspace's
 * derived token and report that workspace as its own. A bot that answers for
 * another workspace, or none, is refused, so `workspaces/{id}.bot` can never
 * come to name someone else's data.
 */

export class BotConnectError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "BotConnectError";
  }
}

/** Ask the bot which workspace it serves, with the token it should hold. */
export async function checkBot(origin: string, workspace: Workspace): Promise<void> {
  const token = deriveBotToken(workspace.id);
  let response: Response;
  try {
    response = await fetch(`${origin}/internal/console/capabilities`, {
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
  } catch {
    throw new BotConnectError(`Your bot could not be reached at ${origin}.`);
  }
  if (response.status === 401 || response.status === 403) {
    throw new BotConnectError("Your bot refused this workspace's token.");
  }
  if (!response.ok) throw new BotConnectError(`Your bot answered ${response.status} when asked what it serves.`);
  let body: unknown;
  try { body = await response.json(); } catch { throw new BotConnectError("Your bot's answer could not be read."); }
  const writes = (body as { writes?: { workspace?: unknown } } | null)?.writes;
  if (!botServesWorkspace(writes?.workspace, workspace)) {
    throw new BotConnectError("Your bot is serving a different workspace, so it was not connected.");
  }
}

/** The console API can serve capabilities before the WhatsApp gateway starts. */
export async function checkBotAccountControls(origin: string, workspace: Workspace): Promise<void> {
  try {
    const response = await fetch(`${origin}/internal/console/accounts`, {
      headers: { accept: "application/json", authorization: `Bearer ${deriveBotToken(workspace.id)}` },
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Account controls are not ready.");
    checkAccounts(await response.json());
  } catch {
    throw new BotConnectError("Your bot's WhatsApp controls are still starting.");
  }
}

/**
 * Save the bot's address once it has said it is this workspace's. Explicit
 * cached loads are invalidated too; page requests already read the registry
 * fresh through getWorkspace.
 */
export async function connectBot(workspace: Workspace, url: string): Promise<void> {
  const origin = botOrigin(url);
  if (!origin) throw new BotConnectError("That is not a bare https address for a bot.");
  await checkBot(origin, workspace);
  const ref = firestoreAdmin().collection("workspaces").doc(workspace.id);
  const adminUid = await adminAccountUid();
  // A workspace has one bot. Repointing an existing one would move a user off
  // their own data, so a caller that thought there was none is refused rather
  // than obeyed -- the callers' own checks should make this unreachable.
  await firestoreAdmin().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw new BotConnectError("Your workspace could not be found.");
    requireSubscription({ subscription: snapshot.get("subscription"), subscriptionExempt: adminUid !== null && snapshot.get("ownerUid") === adminUid });
    if (snapshot.get("bot")) throw new BotConnectError("Your workspace already has a bot connected.");
    const subscription = startTrial(snapshot.get("subscription"));
    transaction.update(ref, { bot: { baseUrl: origin }, subscription });
    if (!snapshot.get("subscription")?.trialStartedAt) {
      transaction.create(ref.collection("subscriptionEvents").doc("trial-start"), {
        action: "trial-start", at: subscription.trialStartedAt, actor: "bot-provisioning", after: subscription,
      });
    }
  });
  forgetCachedWorkspaces();
}
