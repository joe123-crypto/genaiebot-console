// Register workspaces and connect their bots. Run with the console's server
// credentials, for example:
//
//   node --env-file=.env.local scripts/workspace-admin.mjs create --email you@example.com
//   node --env-file=.env.local scripts/workspace-admin.mjs token --workspace <id> | railway variable set CONSOLE_API_TOKEN --stdin --skip-deploys
//   node --env-file=.env.local scripts/workspace-admin.mjs connect-bot --workspace <id> --url https://<bot origin>
//   node --env-file=.env.local scripts/workspace-admin.mjs show --email you@example.com
//   node --env-file=.env.local scripts/workspace-admin.mjs link --email you@example.com --workspace <id>
//   node --env-file=.env.local scripts/workspace-admin.mjs sweep-bots [--write]
//   node --env-file=.env.local scripts/workspace-admin.mjs merge-sign-in --primary <uid> --secondary <uid> --discard <workspace id> --workspace <workspace id> --line <account id> [--write]
//   node --env-file=.env.local scripts/workspace-admin.mjs fleet status
//   node --env-file=.env.local scripts/workspace-admin.mjs fleet pause --reason "<why>"
//   node --env-file=.env.local scripts/workspace-admin.mjs fleet resume
//   node --env-file=.env.local scripts/workspace-admin.mjs fleet promote --image ghcr.io/<owner>/genaebot:<sha>
//   node --env-file=.env.local scripts/workspace-admin.mjs fleet sync-settings [--write]
//
// The registry is consoleUsers/{uid} -> workspaces/{id}. Not `users`: this
// Firebase project and its uids are shared with agent_genaie, whose profiles
// live in a root `users/{uid}`. `link` points a user at a workspace they
// already own, and removes a `users/{uid}` pointer an earlier version of this
// script wrote there, when that document holds nothing but that pointer.
//
// `create` is how an existing install keeps its data: run it before the console
// version with workspaces is deployed, so the owner's first request finds this
// workspace instead of creating an empty one. Anyone else gets a workspace on
// first sign-in, from the console itself.
//
// `token` prints the bearer the workspace's bot must hold as CONSOLE_API_TOKEN.
// It is derived from BOT_TOKEN_SECRET, exactly as src/lib/workspace.ts derives
// it, so nothing secret is stored in the registry.
//
// `connect-bot` saves the bot's address only after asking the bot itself: it
// must accept the derived token and report this workspace as its own
// (GENAIE_WORKSPACE_ID). A bot that answers for another workspace, or none, is
// refused, so the registry can never point a user at someone else's data.
//
// `sweep-bots` finds bots the console created whose account is gone: a Railway
// service named `bot-<workspace id>` with no `workspaces/{id}` behind it. Since
// account deletion removes the bot itself, these are what an older console
// version left behind, or a teardown that failed and was never asked again. It
// is a dry run unless given `--write`, and then deletes each orphan's service,
// its volume, its pictures under `workspaces/<id>/` (or the older `w/<id>/`) and anything the still-running bot
// wrote back under `workspaces/{id}` -- in that order, for the same reasons
// src/lib/account-deletion.ts gives. It needs BOT_RAILWAY_API_TOKEN,
// BOT_RAILWAY_PROJECT_ID and BOT_RAILWAY_ENVIRONMENT_ID; BOT_TEMPLATE_SERVICE_ID
// is never touched; R2_* is optional and without it pictures are not looked at.
//
// `merge-sign-in` folds a second Google sign-in into an account that is a
// member of another workspace by invite (src/lib/sign-in-alias.ts). The
// secondary's own workspace (`--discard`) goes the way account deletion takes
// a workspace -- provisioning fenced, its bot's service and volumes, its
// pictures, then its tree -- and in between, in one transaction, the
// secondary's `consoleUsers` document becomes an alias of the primary, the
// primary lists it in `linkedSignIns`, and the primary's own setup in the
// workspace it joined starts again. Last, the expired pairing attempts either
// sign-in left on `--line` in that workspace are cleared. Both Firebase
// sign-ins are kept. It refuses unless every document is as described, is a
// dry run unless given `--write`, and can be run again after a failure: what
// is done is skipped. It needs the same Railway settings as `sweep-bots`, and
// R2_*.
//
// `fleet` drives the release rollout to workspace bots (src/lib/fleet-rollout.ts)
// by writing its record, consoleFleet/release; the console's own tick does
// every Railway call. `status` lists each console-built bot, its image and
// where its rollout stands. `pause` stops new bots being started; `resume` lets
// them go on, though the bot that failed stays on its old image until the next
// release. `promote` sets the target by hand -- to roll the whole fleet back to
// an older build, say. `sync-settings` has every bot re-copy the gateway's
// shared values on its next quiet window; Railway keeps no history of a
// variable, so a bot that then fails keeps the new values, and the command
// says so and changes nothing without --write.
import { createHmac, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { subscriptionCommand, verifyRailwayMapping, requestReconciliation } from "./subscription-admin.mjs";
import { pendingSubscription, startTrial } from "../src/domains/subscription.mjs";

export const WORKSPACE_ID = /^[A-Za-z0-9_-]{6,40}$/;
export const USERS_COLLECTION = "consoleUsers";
// What an earlier version of `create` wrote into agent_genaie's `users`.
const STRAY_POINTER_FIELDS = new Set(["email", "workspaceId", "createdAt"]);

/** Whether a `users/{uid}` document is only that stray pointer, nothing more. */
export function isStrayPointer(data, workspaceId) {
  return !!data && data.workspaceId === workspaceId && Object.keys(data).every((key) => STRAY_POINTER_FIELDS.has(key));
}

export function deriveBotToken(workspaceId, secret = process.env.BOT_TOKEN_SECRET?.trim()) {
  if (!WORKSPACE_ID.test(workspaceId ?? "")) throw new Error("the workspace id is invalid");
  if (!secret || secret.length < 32) throw new Error("BOT_TOKEN_SECRET must be set (at least 32 characters)");
  return createHmac("sha256", secret).update(`genaie-bot:${workspaceId}`).digest("base64url");
}

export function newWorkspaceId() {
  return `w${randomBytes(12).toString("base64url")}`;
}

export function botOrigin(value) {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((url.protocol !== "https:" && !loopback) || url.username || url.password || url.search || url.hash ||
      (url.pathname !== "/" && url.pathname !== "")) throw new Error(`${value} is not a bare https origin`);
  return url.origin;
}

/**
 * Ask the bot which workspace it serves, with the token it should hold.
 * @param {string} origin
 * @param {string} workspaceId
 * @param {{ fetchImpl?: (url: string, init: { headers: Record<string, string>, signal?: AbortSignal }) => Promise<Response>, secret?: string }} [options]
 */
export async function checkBot(origin, workspaceId, { fetchImpl = fetch, secret } = {}) {
  const token = deriveBotToken(workspaceId, secret);
  let response;
  try {
    response = await fetchImpl(`${origin}/internal/console/capabilities`, {
      headers: { accept: "application/json", authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000),
    });
  } catch (error) { throw new Error(`could not reach ${origin}: ${error.message}`); }
  if (response.status === 401 || response.status === 403) {
    throw new Error(`${origin} refused this workspace's token: set its CONSOLE_API_TOKEN from \`token --workspace ${workspaceId}\``);
  }
  if (!response.ok) throw new Error(`${origin} answered ${response.status} to capabilities`);
  const body = await response.json();
  const reported = body?.writes?.workspace;
  if (reported !== workspaceId) {
    throw new Error(`${origin} serves ${reported ? `workspace ${reported}` : "no workspace"}, not ${workspaceId}: set its GENAIE_WORKSPACE_ID=${workspaceId} and redeploy it first`);
  }
  return body.writes;
}

const FLEET = ["consoleFleet", "release"];
const IMAGE = /^([a-z0-9.-]+(?::[0-9]+)?\/[a-z0-9._/-]+):([0-9a-f]{40})$/;

/** The fleet record, or null before the first release has been promoted. */
async function readFleetRecord(db) {
  const snapshot = await db.collection(FLEET[0]).doc(FLEET[1]).get();
  return snapshot.exists ? snapshot.data() : null;
}

const shortImage = (image) => (typeof image === "string" ? image.replace(/:([0-9a-f]{7})[0-9a-f]{33}$/, ":$1") : "unknown");

async function fleetStatus(db) {
  const fleet = await readFleetRecord(db);
  const lines = [];
  if (!fleet) lines.push("No release has been promoted yet; new bots are created from BOT_IMAGE.");
  else {
    lines.push(`Target: ${fleet.image} (promoted ${fleet.promotedAt} by ${fleet.source ?? "unknown"})`,
      `Settings generation: ${fleet.settingsGeneration ?? 0}`);
    if (fleet.paused) lines.push(`PAUSED since ${fleet.paused.at}: ${fleet.paused.reason}`);
  }
  const ready = await db.collection("workspaces").where("provisioning.outcome", "==", "ready").get();
  if (ready.empty) lines.push("No console-built bots.");
  for (const document of ready.docs) {
    const data = document.data();
    const release = data.release ?? {};
    const attempt = release.attempt;
    const state = attempt ? `${attempt.stage}${attempt.stage === "failed" ? `: ${attempt.detail}` : ` to ${shortImage(attempt.target)}`}`
      : fleet && release.image === fleet.image && (release.settingsGeneration ?? 0) >= (fleet.settingsGeneration ?? 0) ? "up to date"
      : "behind; waits for its quiet window";
    lines.push(`  ${document.id}  ${shortImage(release.image)}  settings ${release.settingsGeneration ?? 0}  ${state}`);
  }
  return lines.join("\n");
}

async function fleet(subcommand, options) {
  const { db } = await admin();
  const ref = db.collection(FLEET[0]).doc(FLEET[1]);
  const now = new Date().toISOString();
  if (subcommand === "status") return fleetStatus(db);
  if (subcommand === "promote") {
    const match = IMAGE.exec(options.image ?? "");
    if (!match) throw new Error("promote needs --image <registry>/<owner>/genaebot:<40-character commit sha>");
    // The same rule as the console's release route: a build of the repository
    // bots are already created from, never another one.
    const repository = process.env.BOT_IMAGE?.trim().replace(/:[^:/]+$/, "");
    if (repository && repository !== match[1]) throw new Error(`${match[1]} is not the repository BOT_IMAGE names`);
    return db.runTransaction(async (transaction) => {
      const current = (await transaction.get(ref)).data() ?? null;
      // The same image again changes nothing, pause included -- as the console's own promote.
      if (current?.image === options.image) return `${options.image} is already the target; nothing changed.`;
      transaction.set(ref, { image: options.image, promotedAt: now, source: "operator",
        settingsGeneration: current?.settingsGeneration ?? 0, ...(current ? { previousImage: current.image } : {}),
        paused: null, tickLease: current?.tickLease ?? null });
      return `Target is now ${options.image}${current?.paused ? ", and the pause is cleared" : ""}. ` +
        "The next tick starts the first bot that is quiet.";
    });
  }
  if (subcommand === "pause" || subcommand === "resume" || subcommand === "sync-settings") {
    if (subcommand === "pause" && !options.reason) throw new Error("pause needs --reason");
    if (subcommand === "sync-settings" && !options.write) {
      return "Every bot would re-copy the gateway's shared settings (keeping its own gateway password) and be " +
        "redeployed, one at a time in its quiet window. Railway keeps no history of a variable, so a bot that " +
        "then fails is put back on its image but KEEPS the new settings. Run again with --write to do it.";
    }
    return db.runTransaction(async (transaction) => {
      const current = (await transaction.get(ref)).data();
      if (!current) throw new Error("no release has been promoted yet");
      const change = subcommand === "pause" ? { paused: { at: now, reason: String(options.reason).slice(0, 400) } }
        : subcommand === "resume" ? { paused: null }
        : { settingsGeneration: (current.settingsGeneration ?? 0) + 1 };
      transaction.update(ref, change);
      return subcommand === "pause" ? "Paused: no new bot will be started."
        : subcommand === "resume" ? "Resumed. A bot that failed stays on its old image until the next release."
        : `Settings generation is now ${change.settingsGeneration}; bots pick it up one at a time.`;
    });
  }
  throw new Error("usage: workspace-admin.mjs fleet status|pause|resume|promote|sync-settings");
}

/** Switches that take no value. Everything else is `--name value`. */
const FLAGS = new Set(["write"]);

function argsOf(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i += 1) {
    const name = rest[i]?.startsWith("--") ? rest[i].slice(2) : null;
    if (name && FLAGS.has(name)) { options[name] = true; continue; }
    if (!name || rest[i + 1] === undefined) throw new Error(`unexpected argument ${rest[i] ?? ""}`);
    options[name] = rest[i + 1];
    i += 1;
  }
  return { command, options };
}

async function admin() {
  const { applicationDefault, cert, initializeApp } = await import("firebase-admin/app");
  const { getAuth } = await import("firebase-admin/auth");
  const { getFirestore, FieldValue } = await import("firebase-admin/firestore");
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error("FIREBASE_PROJECT_ID is not set");
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  const app = initializeApp({ projectId, credential: clientEmail && privateKey
    ? cert({ projectId, clientEmail, privateKey }) : applicationDefault() }, "genaie-workspace-admin");
  return { auth: getAuth(app), db: getFirestore(app), FieldValue };
}

async function create({ email, name }) {
  if (!email) throw new Error("create needs --email");
  const { auth, db, FieldValue } = await admin();
  const user = await auth.getUserByEmail(email);
  const id = newWorkspaceId();
  await db.runTransaction(async (transaction) => {
    const userRef = db.collection(USERS_COLLECTION).doc(user.uid);
    const existing = await transaction.get(userRef);
    if (existing.exists) {
      throw new Error(`${email} already has workspace ${existing.get("workspaceId")}; not creating another`);
    }
    transaction.create(db.collection("workspaces").doc(id), {
      name: (name || `${user.displayName || email}'s workspace`).slice(0, 120), ownerUid: user.uid,
      createdAt: FieldValue.serverTimestamp(), bot: null,
      subscription: pendingSubscription(),
    });
    transaction.create(userRef, { email, workspaceId: id, createdAt: FieldValue.serverTimestamp() });
  });
  return `created workspace ${id} for ${email} (uid ${user.uid})`;
}

async function connectBot({ workspace, url, service }) {
  if (!workspace || !url) throw new Error("connect-bot needs --workspace and --url");
  const origin = botOrigin(url);
  const writes = await checkBot(origin, workspace);
  const { db } = await admin();
  const ref = db.collection("workspaces").doc(workspace);
  const snapshot = await ref.get();
  if (!snapshot.exists) throw new Error(`no workspace ${workspace}`);
  const mapping = service ? await verifyRailwayMapping(workspace, { ...snapshot.data(), bot: { baseUrl: origin } }, service, { checkBot }) : null;
  await db.runTransaction(async (transaction) => {
    const current = await transaction.get(ref);
    if (!current.exists) throw new Error("workspace no longer exists");
    if (current.get("deletingAt") || Date.parse(current.get("subscriptionRuntime")?.lease?.until ?? "") > Date.now()) throw new Error("workspace is busy");
    transaction.update(ref, { bot: { baseUrl: origin }, ...(mapping ? {
      subscriptionBot: mapping, subscription: startTrial(current.get("subscription"), current.readTime.toMillis()),
    } : {}) });
  });
  const prefix = writes?.campaignCreation?.keyPrefix;
  return `connected ${origin} to workspace ${workspace} (pictures under ${prefix ?? "an unreported prefix"}). ` +
    "The console picks it up within 30 seconds." + (mapping ? " Its subscription trial is recorded." : " Subscription enrollment requires a verified Railway mapping; use subscription map and migrate.");
}

async function show({ email }) {
  if (!email) throw new Error("show needs --email");
  const { auth, db } = await admin();
  const user = await auth.getUserByEmail(email);
  const pointer = await db.collection(USERS_COLLECTION).doc(user.uid).get();
  if (!pointer.exists) return `${email} (uid ${user.uid}) has no workspace yet`;
  const aliasOf = pointer.get("aliasOf");
  if (aliasOf) return JSON.stringify({ uid: user.uid, aliasOf, note: `signs in as ${aliasOf}: run show with that account's email` }, null, 2);
  const workspace = await db.collection("workspaces").doc(pointer.get("workspaceId")).get();
  const data = workspace.data() ?? {};
  // Who else is in it, and whether this user is there by invite. Emails and
  // roles only: access levels are on the console's Members page.
  const members = Object.entries(data.members ?? {}).map(([uid, entry]) => ({ uid, email: entry?.email ?? null, role: entry?.role ?? "member" }));
  return JSON.stringify({ uid: user.uid, workspace: workspace.id, name: data.name, ownerUid: data.ownerUid,
                          bot: data.bot ?? null, members, joined: pointer.get("joined") ?? null,
                          previousWorkspaceId: pointer.get("previousWorkspaceId") ?? null,
                          linkedSignIns: pointer.get("linkedSignIns") ?? [] }, null, 2);
}

async function link({ email, workspace }) {
  if (!email || !workspace) throw new Error("link needs --email and --workspace");
  if (!WORKSPACE_ID.test(workspace)) throw new Error("the workspace id is invalid");
  const { auth, db, FieldValue } = await admin();
  const user = await auth.getUserByEmail(email);
  const notes = [];
  await db.runTransaction(async (transaction) => {
    const workspaceRef = db.collection("workspaces").doc(workspace);
    const pointerRef = db.collection(USERS_COLLECTION).doc(user.uid);
    const strayRef = db.collection("users").doc(user.uid);
    const [owned, pointer, stray] = await Promise.all([
      transaction.get(workspaceRef), transaction.get(pointerRef), transaction.get(strayRef)]);
    if (!owned.exists) throw new Error(`no workspace ${workspace}`);
    if (owned.get("ownerUid") !== user.uid) throw new Error(`workspace ${workspace} is not owned by ${email}`);
    if (pointer.exists && pointer.get("workspaceId") !== workspace) {
      throw new Error(`${email} already points at workspace ${pointer.get("workspaceId")}; not changing it`);
    }
    if (!pointer.exists) {
      transaction.create(pointerRef, { email, workspaceId: workspace, createdAt: FieldValue.serverTimestamp() });
      notes.push(`pointed ${email} at workspace ${workspace}`);
    } else notes.push(`${email} already points at workspace ${workspace}`);
    if (isStrayPointer(stray.data(), workspace)) {
      transaction.delete(strayRef);
      notes.push(`removed the stray users/${user.uid} pointer`);
    } else if (stray.exists) {
      notes.push(`left users/${user.uid} alone: it holds another app's data`);
    }
  });
  return notes.join("\n");
}

/** The provisioner's name for a workspace's bot, and nothing else's. */
const BOT_SERVICE = /^bot-([A-Za-z0-9_-]{6,40})$/;

/**
 * Which services are console-built bots whose workspace is gone, and the
 * volumes on each. Pure, so the rules that decide what may be deleted can be
 * tested without Railway: a name the provisioner gives, never the template,
 * and only when the registry has no such workspace. Volumes are matched while
 * still mounted, because once the service goes nothing says whose they were;
 * a detached one is only reported, for the same reason.
 *
 * @param {{ services: {id: string, name: string}[], volumes: {volumeId: string, name: string, serviceId: string | null, pendingDeletion: boolean}[], existing: Set<string>, templateServiceId?: string }} inventory
 */
export function sweepPlan({ services, volumes, existing, templateServiceId }) {
  const orphans = [];
  for (const service of services) {
    const workspaceId = BOT_SERVICE.exec(service.name)?.[1];
    if (!workspaceId || service.id === templateServiceId || existing.has(workspaceId)) continue;
    orphans.push({
      workspaceId, service,
      volumes: volumes.filter((volume) => volume.serviceId === service.id && !volume.pendingDeletion).map((volume) => volume.volumeId),
    });
  }
  const detached = volumes.filter((volume) => volume.serviceId === null && !volume.pendingDeletion && volume.name.startsWith("bot-"));
  return { orphans, detached };
}

function railwaySettings() {
  const read = (name) => process.env[name]?.trim() || "";
  const settings = {
    token: read("BOT_RAILWAY_API_TOKEN"), projectId: read("BOT_RAILWAY_PROJECT_ID"),
    environmentId: read("BOT_RAILWAY_ENVIRONMENT_ID"), templateServiceId: read("BOT_TEMPLATE_SERVICE_ID") || undefined,
  };
  if (!settings.token || !settings.projectId || !settings.environmentId) {
    throw new Error("sweep-bots needs BOT_RAILWAY_API_TOKEN, BOT_RAILWAY_PROJECT_ID and BOT_RAILWAY_ENVIRONMENT_ID");
  }
  return settings;
}

async function railway(settings, document, variables) {
  const response = await fetch("https://backboard.railway.com/graphql/v2", {
    method: "POST", signal: AbortSignal.timeout(20_000),
    headers: { "content-type": "application/json", authorization: `Bearer ${settings.token}` },
    body: JSON.stringify({ query: document, variables }),
  });
  const body = await response.json().catch(() => null);
  // Railway's messages only: an error can quote the request, which holds the token.
  const errors = Array.isArray(body?.errors) ? body.errors.map((error) => error?.message).filter(Boolean).join("; ") : "";
  if (!response.ok || errors || !body?.data) throw new Error(`Railway refused: ${errors || response.status}`);
  return body.data;
}

async function railwayInventory(settings) {
  const project = await railway(settings, `query($projectId: String!) {
    project(id: $projectId) { services { edges { node { id name } } } } }`, { projectId: settings.projectId });
  const environment = await railway(settings, `query($environmentId: String!) {
    environment(id: $environmentId) { volumeInstances { edges { node { volumeId serviceId isPendingDeletion volume { name } } } } } }`,
  { environmentId: settings.environmentId });
  const services = project.project.services.edges.map(({ node }) => {
    if (typeof node?.id !== "string" || typeof node?.name !== "string") throw new Error("Railway listed a service this script cannot read");
    return { id: node.id, name: node.name };
  });
  const volumes = environment.environment.volumeInstances.edges.map(({ node }) => {
    if (typeof node?.volumeId !== "string" || typeof node?.isPendingDeletion !== "boolean") {
      throw new Error("Railway listed a volume this script cannot read");
    }
    return { volumeId: node.volumeId, name: node.volume?.name ?? "", serviceId: node.serviceId ?? null, pendingDeletion: node.isPendingDeletion };
  });
  return { services, volumes };
}

async function bucket() {
  const names = ["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"];
  if (!names.every((name) => process.env[name]?.trim())) return null;
  const { S3Client, ListObjectsV2Command, DeleteObjectCommand } = await import("@aws-sdk/client-s3");
  const client = new S3Client({
    forcePathStyle: true, requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
    region: "auto", endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY },
  });
  const Bucket = process.env.R2_BUCKET;
  return {
    /** Every key under the workspace's own prefixes, and only there:
     *  `workspaces/<id>/`, and `w/<id>/` from bots older than that layout. */
    async keys(workspaceId) {
      if (!WORKSPACE_ID.test(workspaceId)) throw new Error("the workspace id is invalid");
      const keys = [];
      for (const prefix of [`workspaces/${workspaceId}/`, `w/${workspaceId}/`]) {
        let token;
        do {
          const page = await client.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }));
          for (const object of page.Contents ?? []) if (object.Key?.startsWith(prefix)) keys.push(object.Key);
          token = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (token);
      }
      return keys;
    },
    async remove(key) { await client.send(new DeleteObjectCommand({ Bucket, Key: key })); },
  };
}

async function sweepBots({ write }) {
  const settings = railwaySettings();
  const { db } = await admin();
  const inventory = await railwayInventory(settings);
  const existing = new Set();
  for (const service of inventory.services) {
    const workspaceId = BOT_SERVICE.exec(service.name)?.[1];
    if (workspaceId && (await db.collection("workspaces").doc(workspaceId).get()).exists) existing.add(workspaceId);
  }
  const plan = sweepPlan({ ...inventory, existing, templateServiceId: settings.templateServiceId });
  const pictures = await bucket();
  const lines = [write ? "Deleting what is listed." : "Dry run: nothing was deleted. Run again with --write to delete what is listed."];
  if (!plan.orphans.length) lines.push("No orphaned bots: every bot-<id> service has its workspace.");
  for (const orphan of plan.orphans) {
    const tree = db.collection("workspaces").doc(orphan.workspaceId);
    const leftovers = (await tree.listCollections()).map((collection) => collection.id);
    const keys = pictures ? await pictures.keys(orphan.workspaceId) : null;
    lines.push(`orphan ${orphan.service.name} (service ${orphan.service.id}): workspaces/${orphan.workspaceId} does not exist`,
      `  volumes: ${orphan.volumes.join(", ") || "none mounted"}`,
      `  pictures under workspaces/${orphan.workspaceId}/ and w/${orphan.workspaceId}/: ${keys ? keys.length : "not checked (R2_* unset)"}`,
      `  written back under workspaces/${orphan.workspaceId}: ${leftovers.join(", ") || "nothing"}`);
    if (!write) continue;
    // The service first, so the bot stops writing; the volumes it had, which
    // were read while still mounted; then what it left in R2 and Firestore.
    await railway(settings, `mutation($id: String!, $environmentId: String) { serviceDelete(id: $id, environmentId: $environmentId) }`,
      { id: orphan.service.id, environmentId: settings.environmentId });
    for (const volumeId of orphan.volumes) {
      await railway(settings, `mutation($volumeId: String!) { volumeDelete(volumeId: $volumeId) }`, { volumeId });
    }
    for (const key of keys ?? []) await pictures.remove(key);
    await db.recursiveDelete(tree);
    lines.push(`  deleted: the service, ${orphan.volumes.length} volume(s) (Railway erases them after a few days), ` +
      `${keys?.length ?? 0} picture(s), and workspaces/${orphan.workspaceId}`);
  }
  for (const volume of plan.detached) {
    lines.push(`detached volume ${volume.name} (${volume.volumeId}) is mounted on nothing. Not deleted: nothing says ` +
      "whose it was. See docs/provision-bot.md for the one call that deletes it.");
  }
  return lines.join("\n");
}

/** A Firebase uid, as `src/lib/sign-in-alias.ts` accepts one. */
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const untilHeld = (lease, now) => typeof lease?.until === "string" && Date.parse(lease.until) > now;
const isEmpty = (map) => !map || typeof map !== "object" || Object.keys(map).length === 0;

/**
 * What `merge-sign-in` would do next, or why it must not. Pure, so every
 * refusal and every half-finished state can be tested without Firestore or
 * Railway. The documents are as stored (`undefined` when absent).
 *
 * @param {{ primaryUid: string, secondaryUid: string, discardId: string, workspaceId: string, lineId: string, now: number,
 *   primary?: any, secondary?: any, discard?: any, joined?: any,
 *   services: {id: string, name: string}[], volumes: {volumeId: string, serviceId: string | null, pendingDeletion: boolean}[],
 *   templateServiceId?: string, pictures: number | null }} state
 */
export function mergePlan(state) {
  const { primaryUid, secondaryUid, discardId, workspaceId, lineId, now, primary, secondary, discard, joined } = state;
  const refuse = (why) => ({ refuse: why });
  if (!UID.test(primaryUid ?? "") || !UID.test(secondaryUid ?? "") || primaryUid === secondaryUid) return refuse("--primary and --secondary must be two different uids");
  if (!WORKSPACE_ID.test(discardId ?? "") || !WORKSPACE_ID.test(workspaceId ?? "") || discardId === workspaceId) return refuse("--discard and --workspace must be two different workspace ids");
  if (typeof lineId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(lineId)) return refuse("--line must be a line's account id");

  if (!primary) return refuse(`consoleUsers/${primaryUid} does not exist`);
  if (primary.aliasOf) return refuse(`${primaryUid} is itself an alias of ${primary.aliasOf}`);
  if (primary.workspaceId !== workspaceId || primary.joined?.workspaceId !== workspaceId) {
    return refuse(`${primaryUid} is not in ${workspaceId} by invite (points at ${primary.workspaceId ?? "nothing"})`);
  }
  if (!joined) return refuse(`workspaces/${workspaceId} does not exist`);
  if (joined.ownerUid === primaryUid || joined.ownerUid === secondaryUid) return refuse(`${workspaceId} is owned by one of the two sign-ins`);
  if (!joined.members?.[primaryUid]) return refuse(`${workspaceId} has no member entry for ${primaryUid}`);
  if (joined.members?.[secondaryUid]) return refuse(`${workspaceId} also lists ${secondaryUid} as a member: merge their entries by hand first`);

  const linked = Array.isArray(primary.linkedSignIns) && primary.linkedSignIns.includes(secondaryUid);
  const aliased = secondary?.aliasOf === primaryUid;
  if (aliased !== linked) return refuse(`${secondaryUid} and ${primaryUid} disagree about the link: fix it by hand`);
  if (!aliased) {
    if (!secondary) return refuse(`consoleUsers/${secondaryUid} does not exist`);
    if (secondary.aliasOf) return refuse(`${secondaryUid} is already an alias of ${secondary.aliasOf}`);
    if (secondary.workspaceId !== discardId) return refuse(`${secondaryUid} points at ${secondary.workspaceId ?? "nothing"}, not ${discardId}`);
    if (secondary.joined) return refuse(`${secondaryUid} joined a workspace by invite; this only merges a sign-in with a workspace of its own`);
    if (!discard) return refuse(`workspaces/${discardId} does not exist, but ${secondaryUid} still points at it`);
  }
  if (discard) {
    if (discard.ownerUid !== secondaryUid) return refuse(`${discardId} is not owned by ${secondaryUid}`);
    if (!isEmpty(discard.members)) return refuse(`${discardId} has other people in it`);
    if (discard.provisioning?.outcome === "running" && untilHeld(discard.provisioning?.lease, now)) return refuse(`a bot is being built for ${discardId} right now: try again in a minute`);
    if (untilHeld(discard.release?.lease, now)) return refuse(`${discardId}'s bot is being updated right now: try again in a minute`);
  }
  if (state.pictures === null) return refuse("R2_* is not set, so the pictures cannot be checked");

  const service = state.services.find((each) => each.name === `bot-${discardId}`) ?? null;
  if (service && service.id === state.templateServiceId) return refuse("the template service carries this bot's name: not touching it");
  const recorded = discard?.provisioning?.railway?.volumeId;
  const volumes = state.volumes
    .filter((volume) => !volume.pendingDeletion &&
      ((service && volume.serviceId === service.id) || (volume.serviceId === null && volume.volumeId === recorded)))
    .map((volume) => volume.volumeId);
  const sessions = Object.entries(joined.linkSessions ?? {})
    .filter(([, session]) => session?.accountId === lineId && [primaryUid, secondaryUid].includes(session?.uid) &&
      typeof session?.expiresAt === "number" && session.expiresAt < now)
    .map(([id]) => id);

  const steps = [];
  if (discard) steps.push("fence");
  if (service) steps.push("service");
  if (volumes.length) steps.push("volumes");
  if (state.pictures > 0) steps.push("pictures");
  if (!aliased) steps.push("alias");
  if (discard) steps.push("workspace");
  if (sessions.length) steps.push("sessions");
  return { steps, service, volumes, sessions, aliased };
}

async function mergeSignIn({ primary: primaryUid, secondary: secondaryUid, discard: discardId, workspace: workspaceId, line: lineId, write }) {
  if (!primaryUid || !secondaryUid || !discardId || !workspaceId || !lineId) {
    throw new Error("merge-sign-in needs --primary, --secondary, --discard, --workspace and --line");
  }
  const settings = railwaySettings();
  const { db, FieldValue } = await admin();
  const users = db.collection(USERS_COLLECTION);
  const workspaces = db.collection("workspaces");
  const refs = { primary: users.doc(primaryUid), secondary: users.doc(secondaryUid),
    discard: workspaces.doc(discardId), joined: workspaces.doc(workspaceId) };
  const read = async () => Object.fromEntries(await Promise.all(Object.entries(refs).map(async ([name, ref]) => [name, (await ref.get()).data()])));
  const pictures = await bucket();
  const inventory = await railwayInventory(settings);
  const keys = pictures && WORKSPACE_ID.test(discardId) ? await pictures.keys(discardId) : null;
  const ids = { primaryUid, secondaryUid, discardId, workspaceId, lineId };
  const plan = mergePlan({ ...ids, now: Date.now(), ...await read(), ...inventory,
    templateServiceId: settings.templateServiceId, pictures: keys ? keys.length : null });
  if (plan.refuse) throw new Error(`refusing: ${plan.refuse}`);

  const lines = [write ? "Doing what is listed." : "Dry run: nothing was changed. Run again with --write to do what is listed."];
  const describe = {
    fence: `fence provisioning on workspaces/${discardId}`,
    service: `delete Railway service ${plan.service?.name} (${plan.service?.id})`,
    volumes: `delete Railway volume(s) ${plan.volumes.join(", ")} (Railway erases them after a few days)`,
    pictures: `delete ${keys?.length ?? 0} picture(s) under workspaces/${discardId}/ and w/${discardId}/`,
    alias: `make consoleUsers/${secondaryUid} an alias of ${primaryUid}, list it in linkedSignIns, and restart ${primaryUid}'s setup in ${workspaceId}`,
    workspace: `delete workspaces/${discardId} and everything under it`,
    sessions: `clear expired pairing attempt(s) ${plan.sessions.join(", ")} on ${lineId} in ${workspaceId}`,
  };
  if (!plan.steps.length) lines.push("Nothing left to do: the sign-ins are merged.");
  for (const step of plan.steps) lines.push(`  ${step}: ${describe[step]}`);
  if (!write) return lines.join("\n");

  for (const step of plan.steps) {
    if (step === "fence") {
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(refs.discard);
        const now = Date.now();
        if (!snapshot.exists || snapshot.get("ownerUid") !== secondaryUid) throw new Error(`workspaces/${discardId} changed; nothing was deleted`);
        const run = snapshot.get("provisioning");
        if ((run?.outcome === "running" && untilHeld(run?.lease, now)) || untilHeld(snapshot.get("release")?.lease, now)) {
          throw new Error(`${discardId}'s bot is being built or updated right now: try again in a minute`);
        }
        transaction.update(refs.discard, { deletingAt: new Date(now).toISOString() });
      });
    }
    if (step === "service") {
      await railway(settings, `mutation($id: String!, $environmentId: String) { serviceDelete(id: $id, environmentId: $environmentId) }`,
        { id: plan.service.id, environmentId: settings.environmentId });
    }
    if (step === "volumes") {
      for (const volumeId of plan.volumes) {
        await railway(settings, `mutation($volumeId: String!) { volumeDelete(volumeId: $volumeId) }`, { volumeId });
      }
    }
    if (step === "pictures") for (const key of keys) await pictures.remove(key);
    if (step === "alias") {
      await db.runTransaction(async (transaction) => {
        const [primary, secondary] = [await transaction.get(refs.primary), await transaction.get(refs.secondary)];
        // As read for the plan, still: the same checks, on what is there now.
        if (!primary.exists || primary.get("aliasOf") || primary.get("joined")?.workspaceId !== workspaceId ||
            !secondary.exists || secondary.get("aliasOf") || secondary.get("workspaceId") !== discardId) {
          throw new Error("the two sign-ins changed since they were read; run again to see what is left");
        }
        // The one place a setup goes back to `pending` after it ended: this
        // person's setup restarts under the account they will now use.
        const primaryChange = { linkedSignIns: FieldValue.arrayUnion(secondaryUid),
          "joined.onboarding": { status: "pending", at: FieldValue.serverTimestamp() } };
        if (primary.get("previousWorkspaceId") === discardId) primaryChange.previousWorkspaceId = null;
        transaction.update(refs.primary, primaryChange);
        // Overwritten whole: no workspaceId is left for anything to follow.
        transaction.set(refs.secondary, { email: secondary.get("email") ?? null, aliasOf: primaryUid, aliasedAt: FieldValue.serverTimestamp() });
      });
    }
    if (step === "workspace") await db.recursiveDelete(refs.discard);
    if (step === "sessions") {
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(refs.joined);
        const sessions = { ...(snapshot.get("linkSessions") ?? {}) };
        const now = Date.now();
        let changed = false;
        for (const id of plan.sessions) {
          const session = sessions[id];
          if (session?.accountId === lineId && [primaryUid, secondaryUid].includes(session?.uid) && session.expiresAt < now) {
            delete sessions[id];
            changed = true;
          }
        }
        // The whole map, rewritten, as the console's own line registry does.
        if (changed) transaction.update(refs.joined, { linkSessions: sessions });
      });
    }
    lines.push(`  done: ${step}`);
  }
  return lines.join("\n");
}

export async function main(argv) {
  if (argv[0] === "subscription") {
    const { db } = await admin();
    // Firestore supplies the clock, not the developer laptop's timezone or skew.
    const clock = await db.collection("consoleSubscriptions").doc("rollout").get();
    return subscriptionCommand(argv[1], argsOf(["subscription", ...argv.slice(2)]).options, {
      db, now: clock.readTime.toMillis(),
      verifyMapping: (id, data, serviceId) => verifyRailwayMapping(id, data, serviceId, { checkBot, now: clock.readTime.toMillis() }),
      reconcile: requestReconciliation,
    });
  }
  if (argv[0] === "fleet") return fleet(argv[1], argsOf(["fleet", ...argv.slice(2)]).options);
  const { command, options } = argsOf(argv);
  if (command === "create") return create(options);
  if (command === "token") return deriveBotToken(options.workspace);
  if (command === "connect-bot") return connectBot(options);
  if (command === "show") return show(options);
  if (command === "link") return link(options);
  if (command === "sweep-bots") return sweepBots(options);
  if (command === "merge-sign-in") return mergeSignIn(options);
  throw new Error("usage: workspace-admin.mjs create|token|connect-bot|show|link|sweep-bots|merge-sign-in|fleet|subscription (see docs/subscriptions.md)");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (output) => { process.stdout.write(`${output}\n`); },
    (error) => { process.stderr.write(`workspace-admin: ${error.message}\n`); process.exitCode = 1; },
  );
}
