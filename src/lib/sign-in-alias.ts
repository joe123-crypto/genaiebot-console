import "server-only";
import { AuthUnavailableError, firestoreAdmin } from "./firebase-admin";
import type { Operator } from "./auth-types";

/**
 * One console account, more than one Google sign-in.
 *
 * Someone who signed in with a second Google account can have that sign-in
 * folded into their first. The second sign-in's `consoleUsers` document then
 * names the first instead of a workspace:
 *
 *   consoleUsers/{aliasUid}    { email, aliasOf: primaryUid, aliasedAt }
 *   consoleUsers/{primaryUid}  { ..., linkedSignIns: [aliasUid] }
 *
 * Every request signed in with the alias is that primary account: its uid is
 * the one membership, onboarding, line attribution and deletion all key off.
 * Only the audit trail still says which sign-in acted (`Operator.signIn`).
 *
 * Both sides have to agree. An alias whose primary is missing, is itself an
 * alias, or does not list it back, is refused: nobody is let in on a pointer
 * that only one document vouches for. The console never writes either field;
 * `scripts/workspace-admin.mjs merge-sign-in` does, by hand.
 *
 * An alias document has no `workspaceId`, so if this step were ever skipped,
 * `loadWorkspace` would refuse it rather than create a workspace for it.
 */
export const USERS_COLLECTION = "consoleUsers";

/** A Firebase uid: at most 128 characters, and a safe document id. */
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const CACHE_TTL_MS = 30_000;

type Resolution = { kind: "own" } | { kind: "alias"; uid: string; email: string | null } | { kind: "invalid" };
type Cached = { at: number; resolution: Resolution };
const globalCache = globalThis as typeof globalThis & { __genaieSignInAliases?: Map<string, Cached> };
const cached = globalCache.__genaieSignInAliases ??= new Map();

/** Per process, like the workspace cache. For tests and account deletion. */
export function forgetCachedAliases(): void { cached.clear(); }

async function resolve(uid: string): Promise<Resolution> {
  const users = firestoreAdmin().collection(USERS_COLLECTION);
  const own = await users.doc(uid).get();
  const aliasOf = own.exists ? own.get("aliasOf") : undefined;
  if (aliasOf === undefined || aliasOf === null) return { kind: "own" };
  if (typeof aliasOf !== "string" || !UID.test(aliasOf) || aliasOf === uid) return { kind: "invalid" };
  const primary = await users.doc(aliasOf).get();
  if (!primary.exists) return { kind: "invalid" };
  const chained = primary.get("aliasOf");
  if (chained !== undefined && chained !== null) return { kind: "invalid" };
  const linked = primary.get("linkedSignIns");
  if (!Array.isArray(linked) || !linked.includes(uid)) return { kind: "invalid" };
  const email = primary.get("email");
  return { kind: "alias", uid: aliasOf, email: typeof email === "string" && email ? email : null };
}

/**
 * The console account a verified sign-in opens: itself, or the primary it is
 * an alias of. Null for an alias that does not hold up. Throws
 * `AuthUnavailableError` when the registry cannot be read, never a guess.
 */
export async function resolveOperator(operator: Operator): Promise<Operator | null> {
  const hit = cached.get(operator.uid);
  let resolution: Resolution;
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) resolution = hit.resolution;
  else {
    try { resolution = await resolve(operator.uid); }
    catch { throw new AuthUnavailableError(); }
    cached.set(operator.uid, { at: Date.now(), resolution });
  }
  if (resolution.kind === "own") return operator;
  if (resolution.kind === "invalid") return null;
  return {
    uid: resolution.uid, email: resolution.email ?? operator.email, name: operator.name,
    signIn: { uid: operator.uid, email: operator.email },
  };
}

/** The sign-ins folded into this account, as its own document lists them. */
export function linkedSignInsOf(user: { get(field: string): unknown }): string[] {
  const linked = user.get("linkedSignIns");
  return Array.isArray(linked) ? linked.filter((uid): uid is string => typeof uid === "string" && UID.test(uid)) : [];
}
