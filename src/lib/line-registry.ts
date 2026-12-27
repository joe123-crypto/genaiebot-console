import "server-only";
import type { Operator } from "./auth-types";
import type { AccountsPayload, LinkSession, WhatsAppAccount } from "./account-types";
import { firestoreAdmin } from "./firebase-admin";
import { forgetCachedWorkspace, parseLineRegistry, type Workspace } from "./workspace";
import { memberOf } from "@/src/domains/workspace-access";

/**
 * WhatsApp lines in a workspace several people share.
 *
 * Every line on the bot is the whole workspace's: everyone sees it and its
 * groups, and anyone with write on lines can pause or unlink it. Two things
 * are kept per person, in the console's own registry:
 *
 *   workspaces/{id}.lineLinkedBy  { [lineId]: { uid, name, at } }
 *   workspaces/{id}.linkSessions  { [sessionId]: { uid, name, accountId, expiresAt } }
 *
 * Who linked a line is shown on its card. And a pairing attempt's QR code is
 * for the person who started it: scanning it links *their* phone's WhatsApp to
 * the bot, so nobody else in the workspace is shown it, or can take it over by
 * pressing Link while it is open. A session the registry has no record of (one
 * started before this was recorded) is treated as the owner's.
 */

const SESSION_GRACE_MS = 60_000;
const ACTIVATION_LIFETIME_MS = 300_000;

export function sessionOwner(workspace: Workspace, sessionId: string) {
  return workspace.lines?.sessions[sessionId] ?? null;
}

/** Whether `uid` may see and continue this pairing attempt. */
export function maySeeSession(workspace: Workspace, sessionId: string, uid: string): boolean {
  const recorded = sessionOwner(workspace, sessionId);
  return recorded ? recorded.uid === uid : memberOf(workspace, uid)?.role === "owner";
}

/** Someone else's attempt still open on this line, which Link must not take over. */
export function othersOpenSession(workspace: Workspace, accountId: string, uid: string, now = Date.now()) {
  return Object.values(workspace.lines?.sessions ?? {})
    .find((session) => session.accountId === accountId && session.uid !== uid && session.expiresAt > now) ?? null;
}

/**
 * The account list as this person may see it: another person's pairing
 * attempt is reported as theirs, without the id that would fetch its QR.
 */
export function accountsFor(payload: AccountsPayload, workspace: Workspace, uid: string): AccountsPayload {
  const linkedBy = workspace.lines?.linkedBy ?? {};
  return {
    ...payload,
    accounts: payload.accounts.map((account): WhatsAppAccount => {
      // Only what is known is added: a line nobody recorded reads exactly as the gateway reported it.
      const named = linkedBy[account.id]?.name ? { ...account, linkedBy: linkedBy[account.id].name } : account;
      if (!account.pairingSessionId || maySeeSession(workspace, account.pairingSessionId, uid)) return named;
      const session = sessionOwner(workspace, account.pairingSessionId);
      return { ...named, pairingSessionId: null, pairingBy: session?.name || "Someone else in your workspace" };
    }),
  };
}

type Registry = ReturnType<typeof parseLineRegistry>;

/** Read, change and rewrite the two maps in one transaction. Usually best-effort;
 *  completed deletion uses strict recording so a retry can finish registry cleanup. */
async function change(operator: Operator, workspace: Workspace, edit: (registry: Registry, now: number) => boolean, strict = false): Promise<void> {
  try {
    const db = firestoreAdmin();
    const ref = db.collection("workspaces").doc(workspace.id);
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return;
      const registry = parseLineRegistry(snapshot.get("lineLinkedBy"), snapshot.get("linkSessions"));
      const now = Date.now();
      for (const [id, session] of Object.entries(registry.sessions)) {
        if (session.expiresAt < now - SESSION_GRACE_MS) delete registry.sessions[id];
      }
      if (!edit(registry, now)) return;
      transaction.update(ref, { lineLinkedBy: registry.linkedBy, linkSessions: registry.sessions });
    });
    forgetCachedWorkspace(operator.uid);
  } catch (error) {
    if (strict) throw error;
    console.error("[line-registry] could not record a line change", {
      workspace: workspace.id, error: error instanceof Error ? error.name : "unknown",
    });
  }
}

/** A pairing attempt this person has just started. */
export async function recordSession(operator: Operator, workspace: Workspace, session: LinkSession): Promise<void> {
  // Reserve ownership before the browser can disappear. QR expiry is fixed;
  // acceptance just before it can still need five more minutes of activation.
  const expiresAt = Date.parse(session.expiresAt) +
    (session.state === 'waiting' && session.qrDataUrl ? ACTIVATION_LIFETIME_MS : 0);
  await change(operator, workspace, (registry) => {
    const name = operator.name.slice(0, 120);
    if (session.state === "connected") registry.linkedBy[session.accountId] = { uid: operator.uid, name };
    if (Number.isFinite(expiresAt)) registry.sessions[session.id] = { uid: operator.uid, name, accountId: session.accountId,
      expiresAt: Math.max(expiresAt, registry.sessions[session.id]?.expiresAt ?? 0) };
    return true;
  });
}

/** Attribute a completed link, or release the reservation for a terminal failure. */
export async function recordLinked(operator: Operator, workspace: Workspace, session: LinkSession): Promise<void> {
  if (session.state === 'waiting') return;
  if (session.state !== 'connected') {
    if (!workspace.lines?.sessions[session.id]) return;
    await change(operator, workspace, registry => {
      if (!registry.sessions[session.id]) return false;
      delete registry.sessions[session.id];
      return true;
    });
    return;
  }
  if (workspace.lines?.linkedBy[session.accountId]?.uid === operator.uid && !workspace.lines.sessions[session.id]) return;
  await change(operator, workspace, (registry) => {
    registry.linkedBy[session.accountId] = { uid: operator.uid, name: operator.name.slice(0, 120) };
    delete registry.sessions[session.id];
    return true;
  });
}

/** Unlinked: nobody's phone is behind the line any more. */
export async function recordUnlinked(operator: Operator, workspace: Workspace, accountId: string): Promise<void> {
  if (!workspace.lines?.linkedBy[accountId]) return;
  await change(operator, workspace, (registry) => {
    if (!registry.linkedBy[accountId]) return false;
    delete registry.linkedBy[accountId];
    return true;
  });
}

/** Attribute a verified Facebook or Telegram sign-in without storing its credentials. */
export async function recordChannelLinked(operator: Operator, workspace: Workspace, accountId: string): Promise<void> {
  await change(operator, workspace, (registry) => {
    registry.linkedBy[accountId] = { uid: operator.uid, name: operator.name.slice(0, 120) };
    return true;
  }, true);
}

/** A completed deletion also retires old pairing attempts, including expired ones. */
export async function recordDeleted(operator: Operator, workspace: Workspace, accountId: string): Promise<void> {
  await change(operator, workspace, (registry) => {
    delete registry.linkedBy[accountId];
    for (const [id, session] of Object.entries(registry.sessions)) {
      if (session.accountId === accountId) delete registry.sessions[id];
    }
    return true;
  }, true);
}
