import "server-only";
import { abandonment, activated, consoleRun, type AbandonReason } from "@/src/domains/abandoned-bot";
import { subscriptionManaged } from "@/src/domains/subscription.mjs";
import { connectedAccounts } from "./account-client";
import { removeProvisionedBot, teardownUpstream } from "./bot-teardown";
import { firestoreAdmin } from "./firebase-admin";
import { beginAbandonment } from "./provision-run";
import { botOrigin, deriveBotToken, forgetCachedWorkspaces } from "./workspace";
import { deleteWorkspacePictures } from "./workspace-pictures";

/**
 * Taking back the bots of workspaces that never finished setting up.
 *
 * Which ones, and when, is `src/domains/abandoned-bot`. What happens to one is
 * account deletion's first half and none of its second: the bot's Railway
 * service and volume go, then its pictures, then everything its bot wrote under
 * `workspaces/{id}/` -- in that order, for the reasons `./account-deletion`
 * gives -- and then the workspace document is put back to where a new sign-up
 * starts: no bot, no run, onboarding `pending`. The account, its sign-in, its
 * members and its invites all stay, so its owner's next visit opens the
 * wizard's first step.
 *
 * Before anything goes, the workspace is checked once more for having set up
 * by another road -- a skipped wizard, then a line and a campaign made from the
 * pages -- and kept for good if it has.
 *
 * Called by `POST /api/internal/onboarding/sweep` every few minutes. It takes
 * back at most `perCall` bots a call: Railway's `serviceDelete` can take tens of
 * seconds, and a call has a minute. Every step reads before it acts, so a call
 * that dies part-way is finished by a later one once its fence expires.
 */

export type SweepSummary = {
  /** Legacy workspaces with a console-built bot that is not yet activated. */
  checked: number;
  removed: { workspace: string; reason: AbandonReason; services: string[]; volumes: string[] }[];
  /** Found to have finished setting up from the pages, and kept for good. */
  activated: string[];
  /** Due, and left for a later call: over this call's limit, busy, or unsure. */
  waiting: string[];
  failed: { workspace: string; detail: string }[];
};

const OUTCOMES = ["running", "ready", "failed"];

/** The workspace document fields that are a bot and its setup, cleared on the way back. */
export const BOT_FIELDS = [
  "bot", "provisioning", "release", "deletingAt", "lastSeenAt", "activatedAt", "lineLinkedBy", "linkSessions",
] as const;

type Activation = "yes" | "no" | "unknown";

/**
 * Whether the workspace has a campaign and a connected line, by whatever road.
 * The campaigns are in Firestore and need no bot; the lines only the bot knows.
 * A bot that cannot answer leaves it unknown, which keeps the bot this time.
 */
async function setUpElsewhere(id: string, data: Record<string, unknown>): Promise<Activation> {
  const campaigns = await firestoreAdmin().collection("workspaces").doc(id).collection("campaigns").limit(1).get();
  if (campaigns.empty) return "no";
  const baseUrl = data.bot && typeof data.bot === "object" ? botOrigin((data.bot as { baseUrl?: unknown }).baseUrl) : null;
  if (!baseUrl) return "no";
  try {
    const lines = await connectedAccounts({ baseUrl, token: deriveBotToken(id), workspaceId: id });
    return lines.length ? "yes" : "no";
  } catch {
    return "unknown";
  }
}

/**
 * Everything under `workspaces/{id}/`, then the document reset to a fresh
 * start. `noticed` is whether there was a bot to speak of: a run that failed
 * before building anything is cleared too, but nobody is told a bot was taken.
 */
async function resetWorkspace(id: string, now: number, noticed: boolean): Promise<void> {
  const db = firestoreAdmin();
  const reference = db.collection("workspaces").doc(id);
  for (const collection of await reference.listCollections()) await db.recursiveDelete(collection);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(reference);
    if (!snapshot.exists) return;
    // The whole document, rewritten without the bot's fields: one write, and
    // the one shape a test can check without Firestore's delete sentinel.
    const next: Record<string, unknown> = { ...snapshot.data() };
    for (const field of BOT_FIELDS) delete next[field];
    const at = new Date(now).toISOString();
    next.bot = null;
    next.onboarding = noticed ? { status: "pending", at, botRemovedAt: at } : { status: "pending", at };
    transaction.set(reference, next);
  });
  forgetCachedWorkspaces();
}

export async function sweepAbandonedBots({ now = Date.now(), perCall = 1 } = {}): Promise<SweepSummary> {
  const summary: SweepSummary = { checked: 0, removed: [], activated: [], waiting: [], failed: [] };
  // Do not deserialize workspace membership, campaign/UI settings, or other
  // unrelated fields on every scheduled sweep. Missing subscription fields
  // remain missing (legacy workspaces); existing records, even malformed,
  // still protect subscription-managed workspaces.
  const snapshot = await firestoreAdmin().collection("workspaces")
    .where("provisioning.outcome", "in", OUTCOMES)
    .select("subscription", "onboarding", "activatedAt", "lastSeenAt", "provisioning", "bot")
    .get();
  const due: { id: string; data: Record<string, unknown>; reason: AbandonReason }[] = [];
  for (const document of snapshot.docs) {
    const data = document.data() ?? {};
    if (subscriptionManaged(data) || activated(data) || !consoleRun(data)) continue;
    summary.checked++;
    const reason = abandonment(data, now);
    if (reason) due.push({ id: document.id, data, reason });
  }
  due.sort((a, b) => a.id.localeCompare(b.id));

  for (const { id, data, reason } of due) {
    if (summary.removed.length + summary.failed.length >= perCall) { summary.waiting.push(id); continue; }
    let activation: Activation;
    try { activation = await setUpElsewhere(id, data); }
    catch { summary.waiting.push(id); continue; }
    if (activation === "yes") {
      await firestoreAdmin().collection("workspaces").doc(id).update({ activatedAt: new Date(now).toISOString() });
      forgetCachedWorkspaces();
      summary.activated.push(id);
      continue;
    }
    if (activation === "unknown") { summary.waiting.push(id); continue; }

    const fence = await beginAbandonment(id, (fresh) => abandonment(fresh, now) !== null, now);
    if (fence.kind === "skip") {
      if (fence.reason === "busy" || fence.reason === "deleting") summary.waiting.push(id);
      continue;
    }
    try {
      const removed = await removeProvisionedBot(id, fence.run);
      await deleteWorkspacePictures(id);
      await resetWorkspace(id, now, Boolean(data.bot) || removed.services.length > 0 || removed.volumes.length > 0);
      console.info("[abandoned-bots] took back an unfinished workspace's bot", {
        workspace: id, reason, services: removed.services, volumes: removed.volumes,
        startedAt: fence.run.startedAt, lastSeenAt: typeof data.lastSeenAt === "string" ? data.lastSeenAt : null,
      });
      summary.removed.push({ workspace: id, reason, ...removed });
    } catch (error) {
      // Railway's own words are for this log only: they can quote the request.
      console.error("[abandoned-bots] could not take back a bot", {
        workspace: id, service: fence.run.railway.serviceId, volume: fence.run.railway.volumeId,
        upstream: teardownUpstream(error), error: error instanceof Error ? error.message : "unknown",
      });
      summary.failed.push({ workspace: id, detail: error instanceof Error ? error.message : "unknown" });
    }
  }
  return summary;
}
