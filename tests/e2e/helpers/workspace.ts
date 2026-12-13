import { randomBytes } from "node:crypto";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

/** Console tests seed their prerequisites directly; setup itself has separate coverage. */
export async function seedWorkspace(email: string, status: "done" | "skipped" = "done") {
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099" ||
      process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8085") {
    throw new Error("Workspace fixtures require the local Auth and Firestore emulators.");
  }
  const name = "genaie-workspace-fixtures";
  const app = getApps().find(each => each.name === name) ?? initializeApp({ projectId: "demo-genaie-console" }, name);
  const auth = getAuth(app);
  const user = await auth.getUserByEmail(email).catch((error: unknown) => {
    if ((error as { code?: string }).code !== "auth/user-not-found") throw error;
    return auth.createUser({ email, displayName: "Console Tester" });
  });
  const db = getFirestore(app);
  const userRef = db.collection("consoleUsers").doc(user.uid);
  const existing = await userRef.get();
  const workspaceId = (existing.get("workspaceId") as string | undefined) ?? `w${randomBytes(8).toString("hex")}`;
  const batch = db.batch();
  if (!existing.exists) {
    batch.create(userRef, { email, workspaceId });
    batch.create(db.collection("workspaces").doc(workspaceId), {
      ownerUid: user.uid, name: "Test workspace", bot: null, onboarding: { status },
    });
  } else {
    batch.update(db.collection("workspaces").doc(workspaceId), { onboarding: { status } });
  }
  await batch.commit();
  return { uid: user.uid, workspaceId };
}
