import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubscriptionStore } from "./subscription-store";
let db: SubscriptionStore;
const auth = { getUserByEmail: vi.fn() };
vi.mock("@/src/lib/firebase-admin", () => ({ firestoreAdmin: () => db, firebaseAdminAuth: () => auth,
  AuthUnavailableError: class extends Error {} }));
import { adminAccountUid, adminOwnsWorkspace } from "@/src/lib/admin-account";
import { forgetCachedAliases } from "@/src/lib/sign-in-alias";

beforeEach(() => {
  db = new SubscriptionStore(); forgetCachedAliases(); auth.getUserByEmail.mockReset();
  vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "developer@example.com");
  auth.getUserByEmail.mockResolvedValue({ uid: "admin-uid", email: "developer@example.com", emailVerified: true, disabled: false });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("configured subscription-exempt admin account", () => {
  it("normalizes the configured email and resolves verified Firebase identity", async () => {
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", "  Developer@Example.COM  ");
    expect(await adminAccountUid()).toBe("admin-uid");
    expect(auth.getUserByEmail).toHaveBeenCalledWith("developer@example.com");
    expect(await adminOwnsWorkspace("admin-uid")).toBe(true);
    expect(await adminOwnsWorkspace("another-owner")).toBe(false);
  });

  it.each(["", " ", "not-an-email"])("grants nothing for an unset/invalid setting (%s)", async email => {
    vi.stubEnv("ADMIN_ACCOUNT_EMAIL", email);
    expect(await adminAccountUid()).toBeNull();
    expect(auth.getUserByEmail).not.toHaveBeenCalled();
    expect(await adminOwnsWorkspace(null)).toBe(false);
  });

  it.each([{ emailVerified: false }, { disabled: true }, { email: "someone-else@example.com" }])("refuses unverified, disabled or mismatched accounts", async changes => {
    auth.getUserByEmail.mockResolvedValue({ uid: "admin-uid", email: "developer@example.com", emailVerified: true, disabled: false, ...changes });
    expect(await adminAccountUid()).toBeNull();
  });

  it("treats an unknown configured email as having no exemption", async () => {
    auth.getUserByEmail.mockRejectedValue({ code: "auth/user-not-found" });
    expect(await adminAccountUid()).toBeNull();
  });

  it("propagates lookup outages instead of classifying a possible admin as a paying user", async () => {
    auth.getUserByEmail.mockRejectedValue(new Error("Firebase unavailable"));
    await expect(adminAccountUid()).rejects.toThrow("Firebase unavailable");
  });

  it("resolves a linked Google sign-in only when both account records agree", async () => {
    db.rows.set("consoleUsers/admin-uid", { aliasOf: "primary-uid" });
    db.rows.set("consoleUsers/primary-uid", { linkedSignIns: ["admin-uid"], email: "primary@example.com" });
    expect(await adminAccountUid()).toBe("primary-uid");
    forgetCachedAliases();
    db.rows.set("consoleUsers/primary-uid", { linkedSignIns: [] });
    expect(await adminAccountUid()).toBeNull();
  });
});
