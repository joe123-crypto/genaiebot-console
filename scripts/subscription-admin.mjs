import { createHash } from "node:crypto";
import { grantSubscription, parseSubscription, pendingSubscription, startTrial, subscriptionState, timestamp } from "../src/domains/subscription.mjs";

const ID = /^[A-Za-z0-9_-]{6,40}$/;
const eventKey = (reference) => `payment-${createHash("sha256").update(reference).digest("hex")}`;
const busy = (data, now) => (timestamp(data.subscriptionRuntime?.lease?.until) ?? 0) > now ||
  (timestamp(data.release?.lease?.until) ?? 0) > now || (timestamp(data.provisioning?.lease?.until) ?? 0) > now ||
  (timestamp(data.deletingAt) ?? -Infinity) + 600_000 > now;

/** Privileged Firestore-only mutations. Exported so tests need no real credentials.
 * @param {string} action
 * @param {Record<string, any>} options
 * @param {{db: any, now?: number, verifyMapping?: (id: string, data: any, serviceId: string) => Promise<any>, reconcile?: (id: string) => Promise<string>}} context
 * @returns {Promise<string>}
 */
export async function subscriptionCommand(action, options, { db, now = Date.now(), verifyMapping, reconcile }) {
  if (action === "migrate") return migrate(options, { db, now, verifyMapping });
  const id = options.workspace;
  if (!ID.test(id ?? "")) throw new Error("subscription needs a valid --workspace");
  const ref = db.collection("workspaces").doc(id);
  const snapshot = await ref.get();
  if (!snapshot.exists) throw new Error(`no workspace ${id}`);
  const data = snapshot.data();
  if (action === "status") return JSON.stringify({ workspace: id, ...subscriptionState(data.subscription, now),
    bot: data.subscriptionRuntime ?? null, mapping: data.subscriptionBot ?? null }, null, 2);
  if (!["grant", "revoke", "map", "reconcile"].includes(action)) throw new Error("subscription status|grant|revoke|migrate|map|reconcile");
  if (action === "reconcile") {
    if (!options.write) return `Would reconcile ${id}. Pass --write to stop or restart its bot.`;
    return reconcile ? reconcile(id) : "Set CONSOLE_URL and FLEET_TICK_TOKEN to reconcile immediately; the scheduled worker will retry.";
  }
  if (busy(data, now)) throw new Error("Workspace is being deleted, paused or restarted. Retry after that operation finishes.");
  if (action === "map") {
    if (!options.service || !verifyMapping) throw new Error("map needs --service and configured Railway credentials");
    const mapping = await verifyMapping(id, data, options.service);
    if (!options.write) return `Would save verified Railway mapping for ${id}: ${mapping.serviceId}. Pass --write to save.`;
    await db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      if (!current.exists || busy(current.data(), now) || JSON.stringify(current.get("bot")) !== JSON.stringify(data.bot)) throw new Error("Workspace changed; verify again.");
      tx.update(ref, { subscriptionBot: mapping });
    });
    return `Saved verified Railway mapping for ${id}.`;
  }
  const reference = typeof options.reference === "string" ? options.reference.trim() : "";
  const reason = typeof options.reason === "string" ? options.reason.trim() : "";
  if (action === "grant" && (!reference || reference.length > 200)) throw new Error("grant needs a unique --reference (up to 200 characters)");
  if (action === "revoke" && (!reason || reason.length > 500)) throw new Error("revoke needs --reason (up to 500 characters)");
  const current = parseSubscription(data.subscription);
  if (!current) throw new Error("Enroll the workspace with subscription migrate before changing access.");
  const next = action === "grant" ? grantSubscription(current, Number(options.days), now) : { ...current, revokedAt: new Date(now).toISOString() };
  const events = ref.collection("subscriptionEvents");
  const event = action === "grant" ? events.doc(eventKey(reference)) : events.doc();
  const receiptRef = action === "grant" ? db.collection("consoleSubscriptionPayments").doc(eventKey(reference)) : event;
  const previous = action === "grant" ? await receiptRef.get() : null;
  if (previous?.exists) {
    if (previous.get("workspaceId") !== id) throw new Error("This payment reference was already used for another workspace.");
    if (previous.get("days") !== Number(options.days)) throw new Error("This payment reference was already used with a different duration.");
    return `Payment reference already applied to ${id}; no additional days granted.`;
  }
  if (!options.write) return `Would ${action} subscription for ${id}: ${JSON.stringify(next)}. Pass --write to save.`;
  const applied = await db.runTransaction(async (tx) => {
    const fresh = await tx.get(ref);
    const receipt = await tx.get(receiptRef);
    if (!fresh.exists || busy(fresh.data(), now)) throw new Error("Workspace is busy; retry after its operation finishes.");
    if (action === "grant" && receipt.exists) {
      if (receipt.get("workspaceId") !== id) throw new Error("This payment reference was already used for another workspace.");
      if (receipt.get("days") !== Number(options.days)) throw new Error("Payment reference duration differs.");
      return false;
    }
    const before = parseSubscription(fresh.get("subscription"));
    if (!before) throw new Error("Invalid subscription record; nothing changed.");
    const after = action === "grant" ? grantSubscription(before, Number(options.days), now) : { ...before, revokedAt: new Date(now).toISOString() };
    tx.update(ref, { subscription: after });
    tx.create(event, { action, at: new Date(now).toISOString(), actor: "workspace-admin", before, after,
      ...(action === "grant" ? { reference, days: Number(options.days) } : { reason }) });
    if (action === "grant") tx.create(receiptRef, { workspaceId: id, at: new Date(now).toISOString(), days: Number(options.days) });
    return true;
  });
  const recorded = applied ? `${action === "grant" ? "Subscription payment recorded" : "Subscription revoked"} for ${id}.` : `Payment reference already applied to ${id}; no additional days granted.`;
  if (!applied) return recorded;
  // Payment is committed first. A remote restart failure must never roll it back or reapply it.
  if (!reconcile) return `${recorded}\nBot reconciliation is pending the next scheduled check (normally within five minutes).`;
  try { return `${recorded}\n${await reconcile(id)}`; }
  catch { return `${recorded}\nBot reconciliation could not be verified; the scheduled worker will retry. Do not repeat payment with a new reference.`; }
}

async function migrate(options, { db, now, verifyMapping }) {
  const rollout = db.collection("consoleSubscriptions").doc("rollout");
  const stored = await rollout.get();
  const requested = options["start-at"];
  if (requested !== undefined && timestamp(requested) === null) throw new Error("--start-at must be an ISO timestamp");
  if (stored.exists && timestamp(stored.get("startedAt")) === null) throw new Error("The stored rollout timestamp is invalid.");
  if (stored.exists && requested && timestamp(requested) !== timestamp(stored.get("startedAt"))) throw new Error("Rollout already has a different timestamp; it cannot be reset.");
  let started = stored.exists ? timestamp(stored.get("startedAt")) : requested ? timestamp(requested) : now;
  const documents = (await db.collection("workspaces").get()).docs;
  const candidates = documents.filter((document) => {
    const data = document.data();
    const record = parseSubscription(data.subscription);
    if (record === null) throw new Error(`Invalid subscription on ${document.id}; repair before migration.`);
    return data.bot && !record?.trialStartedAt;
  });
  const mappings = new Map();
  for (const document of candidates) {
    const data = document.data();
    if (!verifyMapping) throw new Error("Migration requires configured Railway credentials and verified bot mappings.");
    const serviceId = data.subscriptionBot?.serviceId ?? data.provisioning?.railway?.serviceId;
    if (!serviceId) throw new Error(`${document.id} needs subscription map --service <verified-service-id> before migration.`);
    mappings.set(document.id, await verifyMapping(document.id, data, serviceId));
  }
  if (!options.write) return `Would start seven-day trials for ${candidates.length} existing bots at ${new Date(started).toISOString()}. Pass --write to save. No existing trial is reset.`;
  // Commit one durable epoch, then resume individual backfills safely after failures.
  started = await db.runTransaction(async (tx) => {
    const existing = await tx.get(rollout);
    if (existing.exists) {
      const epoch = timestamp(existing.get("startedAt"));
      if (epoch === null || requested && timestamp(requested) !== epoch) throw new Error("Rollout timestamp cannot be reset.");
      return epoch;
    }
    tx.create(rollout, { startedAt: new Date(started).toISOString() });
    return started;
  });
  let enrolled = 0;
  for (const document of candidates) {
    const ref = document.ref;
    const changed = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(ref);
      if (!fresh.exists || busy(fresh.data(), now)) throw new Error(`${document.id} is busy; rerun migration to finish.`);
      const record = parseSubscription(fresh.get("subscription"));
      if (record === null) throw new Error(`${document.id} has an invalid subscription.`);
      if (record?.trialStartedAt || !fresh.get("bot")) return false;
      if (JSON.stringify(fresh.get("bot")) !== JSON.stringify(document.get("bot"))) throw new Error(`${document.id} changed; verify again.`);
      const after = startTrial(record ?? pendingSubscription(), started);
      tx.update(ref, { subscription: after, subscriptionBot: mappings.get(document.id) });
      tx.create(ref.collection("subscriptionEvents").doc("trial-rollout"), { action: "trial-rollout", actor: "workspace-admin", at: new Date(now).toISOString(), after });
      return true;
    });
    if (changed) enrolled++;
  }
  return `Enrolled ${enrolled} existing bots. Rollout started ${new Date(started).toISOString()}; reruns cannot extend trials.`;
}

/** Public API reads plus a workspace-authenticated handshake verify a manual mapping.
 * @param {string} workspaceId
 * @param {any} data
 * @param {string} serviceId
 * @param {{checkBot: (origin: string, workspaceId: string) => Promise<unknown>, fetchImpl?: typeof fetch, now?: number}} context
 */
export async function verifyRailwayMapping(workspaceId, data, serviceId, { checkBot, fetchImpl = fetch, now = Date.now() }) {
  const token = process.env.BOT_RAILWAY_API_TOKEN?.trim();
  const projectId = process.env.BOT_RAILWAY_PROJECT_ID?.trim();
  const environmentId = process.env.BOT_RAILWAY_ENVIRONMENT_ID?.trim();
  const template = process.env.BOT_TEMPLATE_SERVICE_ID?.trim();
  if (!token || !projectId || !environmentId || !template || !serviceId || serviceId === template) throw new Error("A non-template Railway service and all BOT_RAILWAY_* settings are required.");
  if (!data.bot?.baseUrl || !checkBot) throw new Error("A connected bot is required to verify the mapping.");
  const response = await fetchImpl("https://backboard.railway.com/graphql/v2", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query: `query($id: String!, $projectId: String!, $environmentId: String!, $serviceId: String!) {
      service(id: $id) { id projectId }
      variables(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId)
    }`, variables: { id: serviceId, projectId, environmentId, serviceId } }), signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("Railway mapping verification failed.");
  const body = await response.json();
  if (body.errors?.length || body.data?.service?.id !== serviceId || body.data?.service?.projectId !== projectId ||
      body.data?.variables?.GENAIE_WORKSPACE_ID !== workspaceId) throw new Error("Railway service identity does not match this workspace.");
  await checkBot(data.bot.baseUrl, workspaceId);
  return { serviceId, projectId, environmentId, verifiedAt: new Date(now).toISOString() };
}

export async function requestReconciliation(workspaceId) {
  const origin = process.env.CONSOLE_URL?.trim();
  const token = process.env.FLEET_TICK_TOKEN?.trim();
  if (!origin || !token || token.length < 32) return "Bot reconciliation is pending the scheduled worker. Set CONSOLE_URL and FLEET_TICK_TOKEN for an immediate attempt.";
  const url = new URL(origin);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error("Invalid CONSOLE_URL");
  const response = await fetch(new URL("/api/internal/subscriptions/reconcile", url), {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ workspaceId }), signal: AbortSignal.timeout(60_000), redirect: "error",
  });
  if (!response.ok) throw new Error("Reconciliation remains pending.");
  const result = await response.json();
  if (result.resumed?.includes(workspaceId)) return "Bot restart verified.";
  if (result.suspended?.includes(workspaceId)) return "Bot suspension verified.";
  return "Subscription saved; bot reconciliation is pending the next scheduled check.";
}
