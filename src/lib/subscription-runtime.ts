import "server-only";
import { randomUUID } from "node:crypto";
import type { DocumentData } from "firebase-admin/firestore";
import { RAILWAY_PROVISIONING } from "@/src/config";
import { workspaceSubscriptionState, timestamp } from "@/src/domains/subscription.mjs";
import { adminAccountUid } from "./admin-account";
import { deletionFenced, leaseHeld, parseRun } from "@/src/domains/provision-run";
import { leaseHeld as releaseHeld, parseBotRelease } from "@/src/domains/bot-release";
import { firestoreAdmin } from "./firebase-admin";
import { checkBot, checkBotAccountControls } from "./bot-connect";
import { botOrigin, forgetCachedWorkspaces, WORKSPACE_ID, type Workspace } from "./workspace";
import { deployService, listServices, listServiceDeployments, readDeploymentStatus, readServiceVariables, serviceName, stopDeployment } from "./railway-bot";

const LEASE_MS = 180_000;
const STOPPED = new Set(["REMOVED", "FAILED", "CRASHED", "SKIPPED"]);
const RUNNING = new Set(["SUCCESS", "SLEEPING"]);
const STARTING = new Set(["BUILDING", "DEPLOYING", "INITIALIZING", "QUEUED", "WAITING", "NEEDS_APPROVAL"]);

export type SubscriptionRuntime = {
  state?: "suspending" | "suspended" | "resuming" | "running" | "error";
  suspendedAt?: string;
  checkedAt?: string;
  deploymentId?: string;
  deployRequestedAt?: string;
  detail?: string;
  lease?: { holder: string; until: string };
};

export type SubscriptionSummary = { checked: number; suspended: string[]; resumed: string[]; waiting: string[]; failed: { workspace: string; detail: string }[] };
const refFor = (id: string) => firestoreAdmin().collection("workspaces").doc(id);

/** Shares the same workspace transaction fence with provisioning, releases and deletion. */
async function claim(id: string, now: number) {
  return firestoreAdmin().runTransaction(async (tx) => {
    const ref = refFor(id);
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) return null;
    const data = snapshot.data()!;
    const runtime: SubscriptionRuntime = data.subscriptionRuntime ?? {};
    const run = parseRun(data.provisioning);
    if (data.subscription === undefined || deletionFenced(data.deletingAt, now) ||
        run && leaseHeld(run, now) || releaseHeld(parseBotRelease(data.release).lease, now) ||
        (timestamp(runtime.lease?.until) ?? 0) > now) return null;
    const holder = randomUUID();
    tx.update(ref, { subscriptionRuntime: { ...runtime, checkedAt: new Date(now).toISOString(),
      lease: { holder, until: new Date(now + LEASE_MS).toISOString() } } });
    return { data, runtime, holder };
  });
}

async function save(id: string, holder: string, runtime: SubscriptionRuntime, release = false) {
  await firestoreAdmin().runTransaction(async (tx) => {
    const ref = refFor(id);
    const snapshot = await tx.get(ref);
    const current: SubscriptionRuntime = snapshot.get("subscriptionRuntime") ?? {};
    if (!snapshot.exists || current.lease?.holder !== holder) throw new Error("Subscription operation lost its lease.");
    const next = { ...runtime, checkedAt: new Date().toISOString() };
    if (!release) next.lease = current.lease;
    else delete next.lease;
    const patch: DocumentData = { subscriptionRuntime: next };
    // An interrupted release must not later roll a renewed bot back using its stale attempt.
    if (next.state === "suspending" && snapshot.get("release")?.attempt) {
      const { attempt: _attempt, ...releaseRecord } = snapshot.get("release");
      patch.release = releaseRecord;
    }
    tx.update(ref, patch);
  });
  forgetCachedWorkspaces();
}

/** Explicit identity checks precede every stop/restart. No URL-to-service inference. */
async function managedService(id: string, data: DocumentData): Promise<string> {
  const config = RAILWAY_PROVISIONING;
  if (!config) throw new Error("Bot hosting is not configured. Suspension or restart remains pending.");
  const mapped = data.subscriptionBot;
  const run = parseRun(data.provisioning);
  const serviceId = mapped?.serviceId ?? run?.railway.serviceId;
  if (!serviceId || serviceId === config.templateServiceId || mapped &&
      (mapped.projectId !== config.projectId || mapped.environmentId !== config.environmentId || !timestamp(mapped.verifiedAt))) {
    throw new Error("This bot needs a verified Railway resource mapping before subscriptions can control it.");
  }
  const listed = (await listServices()).find((service) => service.id === serviceId);
  if (!listed || !mapped && listed.name !== serviceName(id)) throw new Error("The workspace bot could not be identified safely.");
  const variables = await readServiceVariables(serviceId);
  if (variables.GENAIE_WORKSPACE_ID !== id) throw new Error("The hosting service does not belong to this workspace.");
  return serviceId;
}

/** Bounded, restartable reconciliation. Expired bots are stopped even if nobody opens the site. */
export async function reconcileSubscriptions({ workspaceId, perCall = 5, now = Date.now() }: { workspaceId?: string; perCall?: number; now?: number } = {}): Promise<SubscriptionSummary> {
  if (workspaceId && !WORKSPACE_ID.test(workspaceId)) throw new Error("Invalid workspace ID.");
  const summary: SubscriptionSummary = { checked: 0, suspended: [], resumed: [], waiting: [], failed: [] };
  const adminUid = await adminAccountUid();
  const entitled = (data: DocumentData) => workspaceSubscriptionState({ subscription: data.subscription,
    subscriptionExempt: adminUid !== null && data.ownerUid === adminUid }, now).allowed;
  const documents = workspaceId ? [await refFor(workspaceId).get()] : (await firestoreAdmin().collection("workspaces").get()).docs;
  const candidates = documents.filter((document) => {
    const data = document.data();
    return data?.subscription !== undefined && (!entitled(data) ||
      ["suspended", "suspending", "resuming", "error"].includes(data.subscriptionRuntime?.state));
  }).sort((a, b) => (timestamp(a.get("subscriptionRuntime")?.checkedAt) ?? 0) - (timestamp(b.get("subscriptionRuntime")?.checkedAt) ?? 0));
  const deadline = Date.now() + 45_000;
  for (const document of candidates) {
    if (summary.checked >= perCall || Date.now() >= deadline) { summary.waiting.push(document.id); continue; }
    const owned = await claim(document.id, now);
    if (!owned) { summary.waiting.push(document.id); continue; }
    summary.checked++;
    const { data, holder } = owned;
    let runtime = { ...owned.runtime };
    delete runtime.lease;
    try {
      // No bot or partially reserved resources: never create anything to suspend it.
      if (!data.bot && !parseRun(data.provisioning)?.railway.serviceId) {
        runtime = { ...runtime, state: entitled(data) ? "running" : "suspended" };
        await save(document.id, holder, runtime, true);
        (runtime.state === "running" ? summary.resumed : summary.suspended).push(document.id);
        continue;
      }
      const serviceId = await managedService(document.id, data);
      if (!entitled(data)) {
        runtime = { ...runtime, state: "suspending", suspendedAt: runtime.suspendedAt ?? new Date(now).toISOString() };
        delete runtime.deploymentId;
        delete runtime.deployRequestedAt;
        delete runtime.detail;
        await save(document.id, holder, runtime);
        const deployments = await listServiceDeployments(serviceId);
        for (const deployment of deployments) {
          if (STOPPED.has(deployment.status) || deployment.status === "REMOVING") continue;
          if (!RUNNING.has(deployment.status) && !STARTING.has(deployment.status)) throw new Error("Unrecognized hosting state; suspension is not confirmed.");
          await stopDeployment(deployment.id, STARTING.has(deployment.status));
        }
        const remaining = (await listServiceDeployments(serviceId)).some((d) => !STOPPED.has(d.status));
        runtime.state = remaining ? "suspending" : "suspended";
        await save(document.id, holder, runtime, true);
        (remaining ? summary.waiting : summary.suspended).push(document.id);
      } else {
        runtime.state = "resuming";
        delete runtime.detail;
        const deployments = await listServiceDeployments(serviceId);
        const live = deployments.find((d) => RUNNING.has(d.status) || STARTING.has(d.status));
        if (live) runtime.deploymentId = live.id;
        else if (!runtime.deploymentId || STOPPED.has(await readDeploymentStatus(runtime.deploymentId))) {
          // Persist intent BEFORE the remote mutation. An uncertain response is reconciled by listing deployments.
          // Wait ten minutes before retrying an ambiguous deploy, avoiding duplicate starts on delayed API reads.
          if (runtime.deployRequestedAt && now - (timestamp(runtime.deployRequestedAt) ?? 0) < 600_000) {
            await save(document.id, holder, runtime, true);
            summary.waiting.push(document.id);
            continue;
          }
          runtime.deployRequestedAt = new Date(now).toISOString();
          await save(document.id, holder, runtime);
          runtime.deploymentId = await deployService(serviceId);
          await save(document.id, holder, runtime);
        }
        if (!runtime.deploymentId || !RUNNING.has(await readDeploymentStatus(runtime.deploymentId))) {
          await save(document.id, holder, runtime, true);
          summary.waiting.push(document.id);
          continue;
        }
        const baseUrl = botOrigin(data.bot?.baseUrl);
        if (!baseUrl) throw new Error("The bot address is unavailable; restart verification is pending.");
        const workspace: Workspace = { id: document.id, name: data.name, ownerUid: data.ownerUid, bot: { baseUrl }, onboarding: "done" };
        await checkBot(baseUrl, workspace);
        await checkBotAccountControls(baseUrl, workspace);
        runtime = { state: "running", checkedAt: new Date(now).toISOString(), deploymentId: runtime.deploymentId };
        await save(document.id, holder, runtime, true);
        summary.resumed.push(document.id);
      }
    } catch (error) {
      const detail = "Bot suspension or restart could not be verified. The next background check will retry.";
      runtime = { ...runtime, state: "error", detail };
      await save(document.id, holder, runtime, true);
      console.error("[subscriptions] reconciliation failed", { workspace: document.id, error: error instanceof Error ? error.name : "unknown" });
      summary.failed.push({ workspace: document.id, detail });
    }
  }
  return summary;
}
