"use server";

import { revalidatePath } from "next/cache";
import { requireOperator } from "@/src/lib/auth";
import type { Operator } from "@/src/lib/auth-types";
import {
  createInvite, leaveWorkspace, removeMember, revokeInvite, setMemberAccess, setMemberRole, transferOwnership,
} from "@/src/lib/workspace-members";

/**
 * The members screen's changes. Each one checks, on the server and against
 * the registry as it is now, that the person asking may make it
 * (`src/lib/workspace-members`); the screen hiding a button is never the guard.
 */

type Outcome = { ok: true } | { ok: false; detail: string };
const FAILED = "Nothing was changed: the workspace could not be updated. Try again shortly.";

async function run<T extends { ok: boolean }>(work: (operator: Operator) => Promise<T>, reload = true): Promise<T | { ok: false; detail: string }> {
  const operator = await requireOperator();
  try {
    const outcome = await work(operator);
    if (reload && outcome.ok) revalidatePath("/members");
    return outcome;
  } catch {
    return { ok: false, detail: FAILED };
  }
}

export async function createInviteAction(role: unknown, access: unknown) {
  return run((operator) => createInvite(operator, { role, access }));
}

export async function revokeInviteAction(id: unknown): Promise<Outcome> {
  return run((operator) => revokeInvite(operator, id));
}

export async function setMemberAccessAction(uid: unknown, access: unknown): Promise<Outcome> {
  return run((operator) => setMemberAccess(operator, uid, access));
}

export async function setMemberRoleAction(uid: unknown, role: unknown): Promise<Outcome> {
  return run((operator) => setMemberRole(operator, uid, role));
}

export async function removeMemberAction(uid: unknown): Promise<Outcome> {
  return run((operator) => removeMember(operator, uid));
}

export async function transferOwnershipAction(uid: unknown): Promise<Outcome> {
  return run((operator) => transferOwnership(operator, uid));
}

/** The browser reloads after this: every page it had was of the workspace left behind. */
export async function leaveWorkspaceAction(): Promise<Outcome> {
  return run((operator) => leaveWorkspace(operator), false);
}
