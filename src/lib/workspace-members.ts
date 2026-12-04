import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { FieldValue, Timestamp, type DocumentData, type DocumentReference } from "firebase-admin/firestore";
import type { Operator } from "./auth-types";
import { firebaseAdminAuth, firestoreAdmin } from "./firebase-admin";
import {
  USERS_COLLECTION, WORKSPACE_ID, forgetCachedWorkspace, loadWorkspace, registryDate, rehome, type Workspace,
} from "./workspace";
import { manageDenial, ownerDenial, type Denial } from "./workspace-guard";
import {
  MAX_MEMBERS, OWNER_ONLY_REASON, PRESETS, headcount, memberOf, parseAccess, parseMembers,
  type Access, type StoredRole,
} from "@/src/domains/workspace-access";

/**
 * Invite links: how a second person (up to five in all) gets into a workspace.
 *
 * An owner or admin makes a link; whoever opens it, signed in, can accept it
 * once, within seven days. The link carries 32 random bytes, and the registry
 * keeps only their SHA-256 (`workspaceInvites/{sha256}`), so the stored invite
 * cannot be turned back into a working link by anyone who reads the database.
 *
 *   workspaceInvites/{sha256(token)}  { workspaceId, createdBy, createdByName,
 *                                       createdAt, expiresAt, role, access,
 *                                       usedBy?, usedAt?, revokedAt? }
 *
 * Accepting moves the joiner's pointer to the workspace (`consoleUsers.joined`
 * names it) and remembers the workspace they left in `previousWorkspaceId`, so
 * leaving or being removed takes them back to it (`rehome`). The workspace
 * they leave is not touched: its bot keeps running, which the join screen says
 * before they accept.
 */

export const INVITES_COLLECTION = "workspaceInvites";
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const INVITE_ID = /^[a-f0-9]{64}$/;

export const inviteId = (token: string) => createHash("sha256").update(token).digest("hex");
export const validToken = (token: unknown): token is string => typeof token === "string" && TOKEN.test(token);

export type InviteState = "valid" | "used" | "expired" | "revoked" | "missing" | "full";
export type InviteSummary = {
  id: string; createdByName: string; createdAt: string | null; expiresAt: string | null;
  role: StoredRole; access: Access;
};
export type InvitePreview = {
  state: InviteState; workspaceName: string; inviterName: string; role: StoredRole; access: Access;
};

const clean = (value: unknown, max = 200) =>
  typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").slice(0, max) : "";

function inviteState(data: DocumentData | undefined, now = Date.now()): Exclude<InviteState, "full"> {
  if (!data || typeof data.workspaceId !== "string") return "missing";
  if (data.revokedAt) return "revoked";
  if (data.usedBy) return "used";
  const expires = Date.parse(registryDate(data.expiresAt) ?? "");
  return Number.isFinite(expires) && expires > now ? "valid" : "expired";
}

const roleOf = (value: unknown): StoredRole => (value === "admin" ? "admin" : "member");

/** Invites still waiting to be used, which each hold a seat. */
async function openInvites(workspaceId: string): Promise<Array<{ id: string; data: DocumentData }>> {
  const snapshot = await firestoreAdmin().collection(INVITES_COLLECTION).where("workspaceId", "==", workspaceId).get();
  return snapshot.docs.map((doc) => ({ id: doc.id, data: doc.data() })).filter(({ data }) => inviteState(data) === "valid");
}

export async function listInvites(workspace: Workspace): Promise<InviteSummary[]> {
  return (await openInvites(workspace.id)).map(({ id, data }) => ({
    id, createdByName: clean(data.createdByName) || "Someone",
    createdAt: registryDate(data.createdAt), expiresAt: registryDate(data.expiresAt),
    role: roleOf(data.role), access: parseAccess(data.access),
  })).sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
}

export type CreatedInvite = { ok: true; token: string; expiresAt: string };

/**
 * A new link, for the owner or an admin. Only the owner can invite an admin.
 * Each open invite holds a seat, so there can never be more links waiting than
 * there is room for people.
 */
export async function createInvite(operator: Operator, request: { role: unknown; access: unknown }): Promise<CreatedInvite | Denial> {
  const denied = await manageDenial(operator);
  if (denied) return denied;
  const workspace = await loadWorkspace(operator, { fresh: true });
  const role = roleOf(request.role);
  if (role === "admin" && workspace.ownerUid !== operator.uid) return { ok: false, detail: OWNER_ONLY_REASON };
  const open = await openInvites(workspace.id);
  if (headcount(workspace) + open.length >= MAX_MEMBERS) {
    return { ok: false, detail: open.length
      ? `This workspace has room for ${MAX_MEMBERS} people, and the open invite links already hold the last seats. Revoke one to make another.`
      : `This workspace already has ${MAX_MEMBERS} people, the most it can have.` };
  }
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  await firestoreAdmin().collection(INVITES_COLLECTION).doc(inviteId(token)).create({
    workspaceId: workspace.id, createdBy: operator.uid, createdByName: clean(operator.name, 120),
    createdAt: FieldValue.serverTimestamp(), expiresAt: Timestamp.fromDate(expiresAt),
    role, access: role === "admin" ? PRESETS.full.access : parseAccess(request.access ?? PRESETS.editor.access),
  });
  return { ok: true, token, expiresAt: expiresAt.toISOString() };
}

/** Revoke an open link of this workspace. Revoking one already gone is not an error. */
export async function revokeInvite(operator: Operator, id: unknown): Promise<{ ok: true } | Denial> {
  const denied = await manageDenial(operator);
  if (denied) return denied;
  if (typeof id !== "string" || !INVITE_ID.test(id)) return { ok: false, detail: "No valid invite was named." };
  const workspace = await loadWorkspace(operator, { fresh: true });
  const db = firestoreAdmin();
  const ref = db.collection(INVITES_COLLECTION).doc(id);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    // Never another workspace's invite, whatever id the browser sends.
    if (!snapshot.exists || snapshot.get("workspaceId") !== workspace.id || inviteState(snapshot.data()) !== "valid") return;
    transaction.update(ref, { revokedAt: FieldValue.serverTimestamp(), revokedBy: operator.uid });
  });
  return { ok: true };
}

/** What the join screen shows before anyone accepts. Reads only. */
export async function previewInvite(token: string): Promise<InvitePreview> {
  const empty: InvitePreview = { state: "missing", workspaceName: "", inviterName: "", role: "member", access: PRESETS.viewer.access };
  if (!validToken(token)) return empty;
  const db = firestoreAdmin();
  const invite = await db.collection(INVITES_COLLECTION).doc(inviteId(token)).get();
  const data = invite.data();
  let state: InviteState = inviteState(data);
  if (state === "missing") return empty;
  const workspace = await db.collection("workspaces").doc(String(data!.workspaceId)).get();
  const ws = workspace.data();
  if (!workspace.exists || typeof ws?.ownerUid !== "string") return empty;
  if (state === "valid" && headcount({ ownerUid: ws.ownerUid, members: parseMembers(ws.members, ws.ownerUid) }) >= MAX_MEMBERS) state = "full";
  return {
    state, workspaceName: clean(ws.name) || "Workspace", inviterName: clean(data!.createdByName) || "Someone",
    role: roleOf(data!.role), access: roleOf(data!.role) === "admin" ? PRESETS.full.access : parseAccess(data!.access),
  };
}

export type CurrentHome = { name: string; hasBot: boolean; owns: boolean; others: number; workspaceId: string } | null;

/**
 * Where the person opening a link is now, read without making anything: a
 * first-time visitor arriving by link has no workspace yet, and should not be
 * given an empty one just to leave it.
 */
export async function currentHome(operator: Operator): Promise<CurrentHome> {
  const db = firestoreAdmin();
  const user = await db.collection(USERS_COLLECTION).doc(operator.uid).get();
  const id = user.get("workspaceId");
  if (!user.exists || typeof id !== "string" || !WORKSPACE_ID.test(id)) return null;
  const workspace = await db.collection("workspaces").doc(id).get();
  const data = workspace.data();
  if (!workspace.exists || typeof data?.ownerUid !== "string") return null;
  const members = parseMembers(data.members, data.ownerUid);
  const owns = data.ownerUid === operator.uid;
  return {
    workspaceId: id, name: clean(data.name) || "Workspace", hasBot: Boolean(data.bot), owns,
    others: owns ? members.length : members.filter((member) => member.uid !== operator.uid).length + 1,
  };
}

export type AcceptOutcome = { ok: true; workspaceId: string } | Denial;

const INVITE_PROBLEMS: Record<Exclude<InviteState, "valid">, string> = {
  used: "This invite link has already been used. Ask for a new one.",
  expired: "This invite link has expired. Ask for a new one.",
  revoked: "This invite link was withdrawn. Ask for a new one.",
  missing: "This invite link is not valid. Check you copied all of it.",
  full: `This workspace already has ${MAX_MEMBERS} people, the most it can have.`,
};

/**
 * Join the workspace a link invites to. One transaction: the invite is still
 * open, there is a seat, and the joiner is moved, recorded and the invite used
 * up together -- two people racing for the last seat, or one person accepting
 * twice, cannot both get in.
 *
 * The owner of a workspace other people are in cannot leave it this way: they
 * would strand those people with nobody to run it. They hand it over or remove
 * them first.
 */
export async function acceptInvite(operator: Operator, token: unknown): Promise<AcceptOutcome> {
  if (!validToken(token)) return { ok: false, detail: INVITE_PROBLEMS.missing };
  const db = firestoreAdmin();
  const inviteRef = db.collection(INVITES_COLLECTION).doc(inviteId(token));
  const userRef = db.collection(USERS_COLLECTION).doc(operator.uid);
  const outcome = await db.runTransaction(async (transaction): Promise<AcceptOutcome> => {
    const invite = await transaction.get(inviteRef);
    const data = invite.data();
    const state = inviteState(data);
    if (state !== "valid") return { ok: false, detail: INVITE_PROBLEMS[state] };
    const workspaceId = String(data!.workspaceId);
    const workspaceRef = db.collection("workspaces").doc(workspaceId);
    const target = await transaction.get(workspaceRef);
    const ws = target.data();
    if (!target.exists || typeof ws?.ownerUid !== "string") return { ok: false, detail: INVITE_PROBLEMS.missing };
    const members = parseMembers(ws.members, ws.ownerUid);
    const user = await transaction.get(userRef);
    const pointer = user.get("workspaceId");

    if (memberOf({ ownerUid: ws.ownerUid, members }, operator.uid)) {
      // Already in. The link stays unused for whoever it was meant for.
      return pointer === workspaceId ? { ok: true, workspaceId }
        : { ok: false, detail: "You are already in this workspace." };
    }
    if (headcount({ ownerUid: ws.ownerUid, members }) >= MAX_MEMBERS) return { ok: false, detail: INVITE_PROBLEMS.full };

    // Where they are now: a workspace of their own, or one they joined before.
    let previous: string | null = null;
    let leaving: { ref: DocumentReference; members: Record<string, unknown> } | null = null;
    if (user.exists && typeof pointer === "string" && WORKSPACE_ID.test(pointer)) {
      const currentRef = db.collection("workspaces").doc(pointer);
      const current = await transaction.get(currentRef);
      const now = current.data();
      if (current.exists && now?.ownerUid === operator.uid) {
        if (parseMembers(now.members, operator.uid).length > 0) {
          return { ok: false, detail: "Other people are in the workspace you own. Hand it over to one of them, or remove them, before you join another." };
        }
        previous = pointer;
      } else {
        // A workspace they had joined: they leave it, and keep the home they came from.
        const kept = user.get("previousWorkspaceId");
        previous = typeof kept === "string" && WORKSPACE_ID.test(kept) ? kept : null;
        if (current.exists && now?.members && typeof now.members === "object" && operator.uid in now.members) {
          const rest = { ...(now.members as Record<string, unknown>) };
          delete rest[operator.uid];
          leaving = { ref: currentRef, members: rest };
        }
      }
    }

    const role = roleOf(data!.role);
    transaction.update(workspaceRef, {
      members: {
        ...(ws.members && typeof ws.members === "object" ? ws.members : {}),
        [operator.uid]: {
          email: clean(operator.email), name: clean(operator.name, 120), role,
          access: role === "admin" ? PRESETS.full.access : parseAccess(data!.access),
          joinedAt: FieldValue.serverTimestamp(), addedBy: clean(data!.createdBy, 128),
        },
      },
    });
    if (leaving) transaction.update(leaving.ref, { members: leaving.members });
    const pointerFields = { workspaceId, joined: { workspaceId, at: FieldValue.serverTimestamp(),
      onboarding: { status: "pending", at: FieldValue.serverTimestamp() } }, previousWorkspaceId: previous };
    if (user.exists) transaction.update(userRef, pointerFields);
    else transaction.create(userRef, { email: operator.email, createdAt: FieldValue.serverTimestamp(), ...pointerFields });
    transaction.update(inviteRef, { usedBy: operator.uid, usedAt: FieldValue.serverTimestamp() });
    return { ok: true, workspaceId };
  });
  forgetCachedWorkspace(operator.uid);
  return outcome;
}

/* ---------------------------------------------------------------------------
 * The people already in a workspace.
 *
 * Every change below re-reads the workspace inside its transaction and checks
 * the actor's place there, not the one their page was rendered with: admins
 * manage members, only the owner manages admins or hands the workspace over,
 * and nobody manages the owner. The map is rewritten whole rather than by a
 * dotted path, because a uid is not a safe field path.
 * ------------------------------------------------------------------------- */

const MEMBER_UID = /^[\x21-\x7e]{1,128}$/;
const NOT_IN = "That person is no longer in this workspace. Reload to see who is.";
type Change = { ok: true } | Denial;

async function changeMembers(
  operator: Operator, uid: unknown,
  change: (context: {
    actor: ReturnType<typeof memberOf>; target: ReturnType<typeof memberOf>; ownerUid: string;
    members: Record<string, Record<string, unknown>>;
  }) => Denial | { next: Record<string, Record<string, unknown>> },
): Promise<Change> {
  const denied = await manageDenial(operator);
  if (denied) return denied;
  if (typeof uid !== "string" || !MEMBER_UID.test(uid)) return { ok: false, detail: "No valid person was named." };
  const workspace = await loadWorkspace(operator, { fresh: true });
  const db = firestoreAdmin();
  const ref = db.collection("workspaces").doc(workspace.id);
  const outcome = await db.runTransaction(async (transaction): Promise<Change> => {
    const snapshot = await transaction.get(ref);
    const data = snapshot.data();
    if (!snapshot.exists || typeof data?.ownerUid !== "string") return { ok: false, detail: "Your workspace could not be loaded." };
    const source = { ownerUid: data.ownerUid, members: parseMembers(data.members, data.ownerUid) };
    const members = { ...(data.members && typeof data.members === "object" ? data.members : {}) } as Record<string, Record<string, unknown>>;
    const result = change({ actor: memberOf(source, operator.uid), target: memberOf(source, uid), ownerUid: data.ownerUid, members });
    if (!("next" in result)) return result;
    transaction.update(ref, { members: result.next });
    return { ok: true };
  });
  forgetCachedWorkspace(operator.uid);
  forgetCachedWorkspace(uid);
  return outcome;
}

function manageable(actor: ReturnType<typeof memberOf>, target: ReturnType<typeof memberOf>, self: boolean): Denial | null {
  if (!target) return { ok: false, detail: NOT_IN };
  if (self) return { ok: false, detail: "You cannot change your own access." };
  if (target.role === "owner") return { ok: false, detail: "Nobody can change the owner's access." };
  if (!actor || actor.role === "member") return { ok: false, detail: "Only the workspace's owner or an admin can do this." };
  if (target.role === "admin" && actor.role !== "owner") return { ok: false, detail: "Only the workspace's owner can change an admin." };
  return null;
}

/** A member's level in each area. Admins already have everything. */
export async function setMemberAccess(operator: Operator, uid: unknown, access: unknown): Promise<Change> {
  return changeMembers(operator, uid, ({ actor, target, members }) => {
    const problem = manageable(actor, target, uid === operator.uid);
    if (problem) return problem;
    if (target!.role === "admin") return { ok: false, detail: "An admin can change everything. Make them a member first to limit what they can change." };
    return { next: { ...members, [uid as string]: { ...members[uid as string], access: parseAccess(access) } } };
  });
}

/** Make a member an admin, or an admin a member again. The owner's alone to do. */
export async function setMemberRole(operator: Operator, uid: unknown, role: unknown): Promise<Change> {
  const denied = await manageDenial(operator);
  if (denied) return denied;
  if (role !== "admin" && role !== "member") return { ok: false, detail: "Choose admin or member." };
  return changeMembers(operator, uid, ({ actor, target, members }) => {
    const problem = manageable(actor, target, uid === operator.uid);
    if (problem) return problem;
    if (actor!.role !== "owner") return { ok: false, detail: OWNER_ONLY_REASON };
    const entry = members[uid as string];
    // Back to a member keeps what they could change as an admin until someone narrows it.
    return { next: { ...members, [uid as string]: { ...entry, role, ...(role === "member" ? { access: PRESETS.full.access } : {}) } } };
  });
}

/**
 * Take someone out of the workspace. Their pointer still names it, and the
 * next request they make finds them gone and takes them home (`rehome`), so
 * nothing of theirs needs touching here.
 */
export async function removeMember(operator: Operator, uid: unknown): Promise<Change> {
  return changeMembers(operator, uid, ({ actor, target, members }) => {
    const problem = manageable(actor, target, uid === operator.uid);
    if (problem) return problem;
    const rest = { ...members };
    delete rest[uid as string];
    return { next: rest };
  });
}

/**
 * Hand the workspace to someone already in it. They become its owner -- with
 * its bot, and with the say over deleting it -- and the old owner stays on as
 * an admin, who can leave like anyone else.
 */
export async function transferOwnership(operator: Operator, uid: unknown): Promise<Change> {
  const denied = await ownerDenial(operator);
  if (denied) return denied;
  if (typeof uid !== "string" || !MEMBER_UID.test(uid) || uid === operator.uid) return { ok: false, detail: "Choose someone else in the workspace." };
  const workspace = await loadWorkspace(operator, { fresh: true });
  if (workspace.ownerUid !== operator.uid) return { ok: false, detail: OWNER_ONLY_REASON };
  const db = firestoreAdmin();
  const ref = db.collection("workspaces").doc(workspace.id);
  const ownerRef = db.collection(USERS_COLLECTION).doc(operator.uid);
  const heirRef = db.collection(USERS_COLLECTION).doc(uid);
  const outcome = await db.runTransaction(async (transaction): Promise<Change> => {
    const snapshot = await transaction.get(ref);
    const data = snapshot.data();
    if (!snapshot.exists || data?.ownerUid !== operator.uid) return { ok: false, detail: OWNER_ONLY_REASON };
    const members = { ...(data.members && typeof data.members === "object" ? data.members : {}) } as Record<string, Record<string, unknown>>;
    if (!members[uid] || !parseMembers(data.members, data.ownerUid).some((member) => member.uid === uid)) {
      return { ok: false, detail: NOT_IN };
    }
    const heir = await transaction.get(heirRef);
    if (!heir.exists || heir.get("workspaceId") !== workspace.id) return { ok: false, detail: NOT_IN };
    delete members[uid];
    members[operator.uid] = {
      email: clean(operator.email), name: clean(operator.name, 120), role: "admin",
      access: PRESETS.full.access, joinedAt: data.createdAt ?? FieldValue.serverTimestamp(), addedBy: uid,
    };
    transaction.update(ref, { ownerUid: uid, members });
    // The new owner stops being someone who joined; the old one starts.
    transaction.update(heirRef, { joined: null });
    transaction.update(ownerRef, { joined: { workspaceId: workspace.id, at: FieldValue.serverTimestamp(),
      onboarding: { status: "done", at: FieldValue.serverTimestamp() } } });
    return { ok: true };
  });
  forgetCachedWorkspace(operator.uid);
  forgetCachedWorkspace(uid);
  return outcome;
}

/** Leave the workspace for the one you came from, or a new empty one. Not for its owner. */
export async function leaveWorkspace(operator: Operator): Promise<Change> {
  const workspace = await loadWorkspace(operator, { fresh: true });
  if (workspace.ownerUid === operator.uid) {
    return { ok: false, detail: "You own this workspace. Hand it over to someone in it before you leave." };
  }
  const home = await rehome(operator, { leaving: workspace.id });
  return home ? { ok: true } : { ok: false, detail: "You could not be taken out of this workspace. Reload and try again." };
}

export type Person = {
  uid: string; name: string; email: string; role: "owner" | "admin" | "member"; access: Access; joinedAt: string | null;
};

/** Everyone in the workspace, the owner first. The owner's name is read from Auth, never required. */
export async function peopleOf(workspace: Workspace): Promise<Person[]> {
  let email = "";
  let name = "";
  try {
    const owner = await firestoreAdmin().collection(USERS_COLLECTION).doc(workspace.ownerUid).get();
    email = clean(owner.get("email"));
  } catch { /* the list still shows the owner, unnamed */ }
  try { name = clean((await firebaseAdminAuth().getUser(workspace.ownerUid)).displayName); } catch { /* the email will do */ }
  return [
    { uid: workspace.ownerUid, name: name || email || "Owner", email, role: "owner", access: PRESETS.full.access, joinedAt: workspace.createdAt ?? null },
    ...(workspace.members ?? []).map((member) => ({ ...member })),
  ];
}
