import "server-only";
import type { Operator } from "./auth-types";
import { BotTeardownError, removeProvisionedBot, teardownUpstream } from "./bot-teardown";
import { firebaseAdminAuth, firestoreAdmin } from "./firebase-admin";
import { ProvisioningBusyError, beginDeletion } from "./provision-run";
import { USERS_COLLECTION, forgetCachedWorkspaces, getWorkspace, readWorkspace, type Workspace } from "./workspace";
import { memberOf } from "@/src/domains/workspace-access";
import { forgetCachedAliases, linkedSignInsOf } from "./sign-in-alias";
import { deleteWorkspacePictures } from "./workspace-pictures";

/**
 * Deleting the signed-in user's account.
 *
 * Which account is never asked for: the workspace comes from `getWorkspace`,
 * which resolves the session's own uid and refuses a pointer to a workspace the
 * user does not own (`canAccess`). Nothing here reads an id from a request, so
 * this cannot be pointed at anybody else's data.
 *
 * What goes, in this order:
 *
 *   1. Nothing yet: provisioning is fenced off (`beginDeletion`), so no poll
 *      can build a service after step 2 has looked for one.
 *   2. The bot this console created for the workspace -- its Railway service,
 *      then its volume (`./bot-teardown`). Railway keeps a deleted volume for a
 *      few days before erasing it. A bot connected by hand is not this
 *      console's to delete, and the screen says so.
 *   3. The workspace's pictures in R2, under `workspaces/<id>/` (and the older `w/<id>/`) (`./workspace-pictures`).
 *   4. `workspaces/{id}` and everything beneath it -- the registry entry, the
 *      run record and the workspace's own data: groups, campaigns, lines,
 *      settings, audit.
 *   5. Any other Google sign-in folded into this account
 *      (`./sign-in-alias`): its Firebase sign-in, then its `consoleUsers`
 *      document, together with `consoleUsers/{uid}`, the pointer to it.
 *   6. The Firebase sign-in itself.
 *
 * Everything outside Firestore goes first, for two reasons. The run record in
 * step 4 is the only thing that names the bot's volume once its service is
 * gone, so it must outlive the teardown. And a bot left running writes back
 * into `workspaces/{id}` after its tree is deleted. If Railway or R2 refuses,
 * the deletion stops there with the account intact, and asking again carries
 * on: every step reads before it acts, so what is already gone is skipped.
 *
 * A linked sign-in goes with its account, whichever of the two asked: left
 * behind, it would either be refused for good (its primary gone) or, once
 * its document went too, sign up afresh as a stranger to everything here.
 * Only a sign-in whose own document says it is an alias of this account is
 * deleted; the primary's list alone is never enough to delete someone.
 *
 * The sign-in dies last on purpose. A failure part-way leaves the user able to
 * sign in and ask again, rather than locked out of a half-deleted workspace
 * only an operator could finish clearing.
 *
 * Someone who is not the owner of the workspace they are in is deleted from
 * it, not with it: the workspace is other people's too. Their member entry
 * goes instead of step 4, and the workspace they left to join it -- if it is
 * still theirs and nobody else is in it -- goes through all of steps 1 to 4,
 * so nothing of theirs is left behind. An owner's workspace goes as it always
 * has; the people in it find it gone on their next request and are taken back
 * to their own (`rehome`).
 */
export class AccountDeletionError extends Error {
  constructor(detail = "Your account could not be deleted. Try again shortly.") {
    super(detail);
    this.name = "AccountDeletionError";
  }
}

const BOT_NOT_REMOVED = "Your bot could not be removed, so your account was kept. Try again shortly.";
const PICTURES_NOT_REMOVED = "Your stored pictures could not be deleted, so your account was kept. Try again shortly.";

/** Steps 1 to 3: everything that lives outside this console's own Firestore. */
async function removeOutsideData(workspace: Workspace): Promise<void> {
  let run;
  try {
    run = await beginDeletion(workspace);
  } catch (error) {
    throw new AccountDeletionError(error instanceof ProvisioningBusyError ? error.detail : undefined);
  }
  try {
    await removeProvisionedBot(workspace.id, run);
  } catch (error) {
    // Railway's own words are for this log, never the browser: a GraphQL error
    // can quote the request, and the request carries the account token.
    console.error("[account-deletion] the bot could not be removed", {
      workspace: workspace.id, service: run?.railway.serviceId, volume: run?.railway.volumeId,
      upstream: teardownUpstream(error), error: error instanceof BotTeardownError ? error.message : undefined,
    });
    throw new AccountDeletionError(error instanceof BotTeardownError ? error.message : BOT_NOT_REMOVED);
  }
  try {
    await deleteWorkspacePictures(workspace.id);
  } catch (error) {
    console.error("[account-deletion] the pictures could not be deleted", {
      workspace: workspace.id, error: error instanceof Error ? error.name : "unknown",
    });
    throw new AccountDeletionError(PICTURES_NOT_REMOVED);
  }
}

/**
 * The workspace a member left to join this one, when deleting them should take
 * it too: it is still theirs, and nobody else is in it.
 */
export async function ownedLeftBehind(operator: Operator): Promise<Workspace | null> {
  const user = await firestoreAdmin().collection(USERS_COLLECTION).doc(operator.uid).get();
  const previous = user.get("previousWorkspaceId");
  if (typeof previous !== "string") return null;
  const workspace = await readWorkspace(previous);
  return workspace && workspace.ownerUid === operator.uid && !workspace.members?.length ? workspace : null;
}

/** The sign-ins folded into this account, each confirmed by its own document. */
async function linkedSignIns(uid: string): Promise<string[]> {
  const users = firestoreAdmin().collection(USERS_COLLECTION);
  const listed = linkedSignInsOf(await users.doc(uid).get()).filter((each) => each !== uid);
  const confirmed: string[] = [];
  for (const alias of listed) {
    const snapshot = await users.doc(alias).get();
    if (snapshot.exists && snapshot.get("aliasOf") === uid) confirmed.push(alias);
  }
  return confirmed;
}

/** A sign-in already gone is what a retry finds, not a failure. */
async function deleteSignIn(uid: string): Promise<void> {
  try { await firebaseAdminAuth().deleteUser(uid); }
  catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "auth/user-not-found")) throw error;
  }
}

export async function deleteAccount(operator: Operator): Promise<void> {
  let workspace: Workspace | null;
  let owned: Workspace[];
  let aliases: string[];
  try {
    workspace = await getWorkspace();
    if (!workspace) throw new AccountDeletionError("Sign in to continue.");
    const owner = memberOf(workspace, operator.uid)?.role === "owner";
    const behind = owner ? null : await ownedLeftBehind(operator);
    owned = owner ? [workspace] : behind ? [behind] : [];
    aliases = await linkedSignIns(operator.uid);
  } catch (error) {
    // The registry could not be read, so which data is this user's is unknown.
    // Deleting the sign-in now would strand it, so nothing is deleted at all.
    if (error instanceof AccountDeletionError) throw error;
    throw new AccountDeletionError();
  }
  const leaving = owned.includes(workspace) ? null : workspace;

  for (const each of owned) await removeOutsideData(each);

  const db = firestoreAdmin();
  try {
    // One call for the document and every subcollection under it.
    for (const each of owned) await db.recursiveDelete(db.collection("workspaces").doc(each.id));
    if (leaving) await leaveOnDeletion(operator, leaving);
  } catch {
    forgetCachedWorkspaces();
    throw new AccountDeletionError();
  }

  try {
    // Before their documents: while those still name this account, a retry
    // from the primary sign-in finds these again.
    for (const alias of aliases) await deleteSignIn(alias);
  } catch {
    forgetCachedWorkspaces();
    throw new AccountDeletionError("Your data was deleted, but a linked sign-in could not be. Try again shortly.");
  }

  try {
    const batch = db.batch();
    for (const alias of aliases) batch.delete(db.collection(USERS_COLLECTION).doc(alias));
    batch.delete(db.collection(USERS_COLLECTION).doc(operator.uid));
    await batch.commit();
    forgetCachedAliases();
  } catch {
    forgetCachedWorkspaces();
    throw new AccountDeletionError();
  }

  try {
    // Every other device's session fails its next revocation check with
    // auth/user-not-found, which `isInvalidCredential` already reads as signed
    // out, so no session outlives this.
    await firebaseAdminAuth().deleteUser(operator.uid);
  } catch {
    forgetCachedWorkspaces();
    throw new AccountDeletionError("Your data was deleted, but your sign-in could not be. Try again shortly.");
  }
  // Per process: another instance can still serve its cached workspace for up
  // to the 30 seconds it caches, as it can after any other workspace change.
  forgetCachedWorkspaces();
}

/** A member's entry out of the shared workspace, which itself stays. */
async function leaveOnDeletion(operator: Operator, workspace: Workspace): Promise<void> {
  const db = firestoreAdmin();
  const ref = db.collection("workspaces").doc(workspace.id);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const members = snapshot.get("members");
    if (!snapshot.exists || !members || typeof members !== "object" || !(operator.uid in members)) return;
    const rest = { ...(members as Record<string, unknown>) };
    delete rest[operator.uid];
    // The whole map, rewritten: a uid is not a safe field path.
    transaction.update(ref, { members: rest });
  });
}
