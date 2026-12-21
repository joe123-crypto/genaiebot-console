import "server-only";
import type { Operator } from "./auth-types";
import { getWorkspace, loadWorkspace, type Workspace } from "./workspace";
import { workspaceSubscriptionState, SUBSCRIPTION_REQUIRED } from "@/src/domains/subscription.mjs";
import {
  MANAGE_ONLY_REASON, OWNER_ONLY_REASON, can, canManageMembers, memberOf, noWriteReason, type Area, type Member,
} from "@/src/domains/workspace-access";

/**
 * The server's half of a member's access: every action and route that changes
 * something asks here before it does, whatever the screen showed. A server
 * action is a reachable POST whether or not its button is rendered, and the
 * bot trusts every call that carries the workspace's token -- so this, and
 * nothing behind it, is what holds a read-only member to reading.
 *
 * The registry is read fresh rather than from the 30-second cache, so a member
 * whose access was lowered or who was removed a moment ago on another instance
 * cannot keep writing until it expires. And the workspace read fresh must be
 * the one the rest of the request is using: if the user has just been moved to
 * another workspace, a write checked against one and sent to the other's bot is
 * refused instead.
 */

export type Denial = { ok: false; detail: string };
type Need = { area: Area } | { manage: true } | { owner: true };

const CHANGED = "Your workspace changed. Reload the page and try again.";
const UNAVAILABLE = "Your workspace could not be loaded, so nothing was changed. Try again shortly.";

async function resolve(operator: Operator): Promise<{ workspace: Workspace; member: Pick<Member, "role" | "access"> } | Denial> {
  let fresh: Workspace;
  let current: Workspace | null;
  try {
    fresh = await loadWorkspace(operator, { fresh: true });
    current = await getWorkspace();
  } catch {
    return { ok: false, detail: UNAVAILABLE };
  }
  if (!current || current.id !== fresh.id) return { ok: false, detail: CHANGED };
  if (!workspaceSubscriptionState(fresh).allowed) return { ok: false, detail: SUBSCRIPTION_REQUIRED };
  const member = memberOf(fresh, operator.uid);
  if (!member) return { ok: false, detail: CHANGED };
  return { workspace: fresh, member };
}

function allowed(member: Pick<Member, "role" | "access">, need: Need): string | null {
  if ("area" in need) return can(member, need.area, "write") ? null : noWriteReason(need.area);
  if ("manage" in need) return canManageMembers(member) ? null : MANAGE_ONLY_REASON;
  return member.role === "owner" ? null : OWNER_ONLY_REASON;
}

/** Null when `operator` may write to `area`; otherwise the outcome to return. */
export async function writeDenial(operator: Operator, area: Area): Promise<Denial | null> {
  return denial(operator, { area });
}

/** Null when `operator` is the owner or an admin. */
export async function manageDenial(operator: Operator): Promise<Denial | null> {
  return denial(operator, { manage: true });
}

/** Null when `operator` owns the workspace. */
export async function ownerDenial(operator: Operator): Promise<Denial | null> {
  return denial(operator, { owner: true });
}

async function denial(operator: Operator, need: Need): Promise<Denial | null> {
  const resolved = await resolve(operator);
  if ("ok" in resolved) return resolved;
  const reason = allowed(resolved.member, need);
  return reason ? { ok: false, detail: reason } : null;
}

/** The same check for an API route: null, or the 403 to answer with. */
export async function apiWriteDenial(operator: Operator, area: Area): Promise<Response | null> {
  return asResponse(await writeDenial(operator, area));
}

export async function apiManageDenial(operator: Operator): Promise<Response | null> {
  return asResponse(await manageDenial(operator));
}

function asResponse(result: Denial | null): Response | null {
  if (!result) return null;
  const status = result.detail === UNAVAILABLE ? 503 : result.detail === CHANGED ? 409 : result.detail === SUBSCRIPTION_REQUIRED ? 402 : 403;
  return Response.json({ error: result.detail }, { status, headers: { "Cache-Control": "no-store" } });
}
