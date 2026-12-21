import "server-only";
import { cache } from "react";
import { firebaseAdminAuth } from "./firebase-admin";
import { resolveOperator } from "./sign-in-alias";

/** Resolve the configured, verified Firebase account, including a linked sign-in.
 * The email is server configuration; workspace/profile emails never grant exemption.
 * React shares this lookup only within the current request, not across users.
 */
export const adminAccountUid = cache(async (): Promise<string | null> => {
  const email = process.env.ADMIN_ACCOUNT_EMAIL?.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  let user;
  try { user = await firebaseAdminAuth().getUserByEmail(email); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "auth/user-not-found") return null;
    // An outage must not accidentally suspend a possible admin workspace.
    throw error;
  }
  if (user.disabled || !user.emailVerified || user.email?.toLowerCase() !== email) return null;
  const operator = await resolveOperator({ uid: user.uid, email: user.email, name: user.displayName || user.email });
  return operator?.uid ?? null;
});

export async function adminOwnsWorkspace(ownerUid: unknown): Promise<boolean> {
  return typeof ownerUid === "string" && ownerUid === await adminAccountUid();
}
