import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { FieldValue, Timestamp, type DocumentData, type DocumentReference } from "firebase-admin/firestore";
import type { Operator } from "./auth-types";
import { firestoreAdmin } from "./firebase-admin";
import {
  USERS_COLLECTION, WORKSPACE_ID, forgetCachedWorkspace, loadWorkspace, registryDate, type Workspace,
} from "./workspace";
import { manageDenial, type Denial } from "./workspace-guard";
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
    const pointerFields = { workspaceId, joined: { workspaceId, at: FieldValue.serverTimestamp() }, previousWorkspaceId: previous };
    if (user.exists) transaction.update(userRef, pointerFields);
    else transaction.create(userRef, { email: operator.email, createdAt: FieldValue.serverTimestamp(), ...pointerFields });
    transaction.update(inviteRef, { usedBy: operator.uid, usedAt: FieldValue.serverTimestamp() });
    return { ok: true, workspaceId };
  });
  forgetCachedWorkspace(operator.uid);
  return outcome;
}
