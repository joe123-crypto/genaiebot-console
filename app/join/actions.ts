"use server";

import { requireOperator } from "@/src/lib/auth";
import { acceptInvite, type AcceptOutcome } from "@/src/lib/workspace-members";

/**
 * Accept an invite link. Next's own origin check on server actions is the
 * cross-site guard, as for every other action; the token is the invitation,
 * and the session says who is accepting it.
 */
export async function acceptInviteAction(token: string): Promise<AcceptOutcome> {
  const operator = await requireOperator();
  try {
    return await acceptInvite(operator, token);
  } catch {
    return { ok: false, detail: "The invite could not be accepted. Nothing was changed; try again shortly." };
  }
}
