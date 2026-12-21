import "server-only";
import { cache } from "react";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import { FieldValue, type DocumentData } from "firebase-admin/firestore";
import { BOT_SOURCE } from "@/src/config";
import { getOperator } from "./auth";
import type { Operator } from "./auth-types";
import { BotUnavailableError } from "./bot-errors";
import { firestoreAdmin } from "./firebase-admin";
import { USERS_COLLECTION } from "./sign-in-alias";
import { canManageMembers, memberOf, parseMembers, type Member } from "@/src/domains/workspace-access";
import { SEEN_EVERY_MS, botRemovedAt, shouldNoteActivity } from "@/src/domains/abandoned-bot";
import { pendingSubscription, workspaceSubscriptionState } from "@/src/domains/subscription.mjs";
import { requireSubscription } from "./subscription-access";
import { adminOwnsWorkspace } from "./admin-account";

/**
 * Whose data a request may see.
 *
 * Every user owns exactly one workspace: an opaque id, with the user as its
 * owner. A workspace's data lives under `workspaces/{id}/` in Firestore and is
 * read and written only by that workspace's own bot deployment, which this
 * console reaches at `bot.baseUrl` with a token derived for that workspace.
 * The registry is two documents per user, read and created here and nowhere
 * else:
 *
 *   consoleUsers/{uid}  { email, workspaceId, createdAt }
 *   workspaces/{id}     { name, ownerUid, createdAt, bot: { baseUrl } | null,
 *                         onboarding: { status, at, botRemovedAt? },
 *                         activatedAt?, lastSeenAt? }
 *
 * `activatedAt` and `lastSeenAt` are how a bot this console built is kept or
 * taken back (`src/domains/abandoned-bot`): a workspace that never finished
 * setting up and goes quiet loses its bot and starts onboarding again.
 *
 * The Firebase project, and its sign-in uids, are shared with other apps:
 * agent_genaie keeps its own profiles in a root `users/{uid}`. That is why the
 * pointer lives in `consoleUsers`, never `users`.
 *
 * Keying data by a workspace rather than by the uid itself is what lets
 * teammates share one without moving any data. The owner is `ownerUid`; up to
 * four more people are in the `members` map (`src/domains/workspace-access`),
 * and `canAccess` below lets in exactly those. A workspace with no map is its
 * owner's alone, as every workspace was before teammates existed.
 *
 * Someone who joined a workspace by invite carries `joined: { workspaceId }`
 * on their `consoleUsers` document, and the workspace they left behind in
 * `previousWorkspaceId`. Only such a pointer is ever moved without being asked
 * (`rehome`): when the workspace it names no longer lists them, or is gone.
 * Any other pointer to a workspace its user cannot access is refused, never
 * followed and never rewritten.
 *
 * A second Google sign-in can be folded into an account: its `consoleUsers`
 * document then holds `aliasOf` and no pointer, and every request from it is
 * the primary's by the time it reaches this file (`./sign-in-alias`).
 *
 * There is deliberately no fallback bot. A workspace without one makes no bot
 * call at all, which is what keeps a new sign-up from ever reaching another
 * user's bot.
 */

/**
 * A workspace must finish the first-run wizard before opening the console.
 * Historical skips are read as pending so setup resumes where it left off.
 */
export type OnboardingStatus = "pending" | "done";

export type Workspace = {
  /** Stored once for the workspace, never derived from an individual sign-in. */
  subscription?: unknown;
  /** Derived from verified Firebase identity and server configuration on each load. */
  subscriptionExempt?: boolean;
  subscriptionRuntime?: { state?: string; detail?: string };
  id: string;
  name: string;
  ownerUid: string;
  bot: { baseUrl: string } | null;
  onboarding: OnboardingStatus;
  /** This invitee's setup, independent of the workspace owner's wizard. */
  memberOnboarding?: OnboardingStatus;
  /** When the workspace was made, which is when its owner signed up: the two
   *  are written in one transaction. Null on a workspace registered before
   *  this was recorded, and absent on a Workspace built from anything but the
   *  registry -- a fleet row has no such date to give. */
  createdAt?: string | null;
  /** Everyone but the owner. Absent on a Workspace built from anything but
   *  the registry, which is read as nobody else. */
  members?: Member[];
  /** Who linked each WhatsApp line, and who started each pairing attempt
   *  (`src/lib/line-registry`). Absent on a workspace that has recorded none. */
  lines?: LineRegistry;
  /** Whether a request should write down that someone is here: true only for
   *  a console-built bot not yet activated (`src/domains/abandoned-bot`). */
  noteActivity?: boolean;
  /** When this workspace's unfinished bot was last taken back, if ever. */
  botRemovedAt?: string | null;
};

export type LineRegistry = {
  linkedBy: Record<string, { uid: string; name: string }>;
  sessions: Record<string, { uid: string; name: string; accountId: string; expiresAt: number }>;
};

const LINE_KEY = /^(?!__proto__$|constructor$|prototype$)[A-Za-z0-9_-]{1,64}$/;

/** Anything unreadable is left out: a line with no record just names nobody. */
export function parseLineRegistry(linkedBy: unknown, sessions: unknown): LineRegistry {
  const text = (value: unknown) => (typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 120) : "");
  const entries = (value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value as Record<string, unknown>) : [];
  const registry: LineRegistry = { linkedBy: {}, sessions: {} };
  for (const [id, raw] of entries(linkedBy)) {
    const entry = raw as Record<string, unknown> | null;
    if (LINE_KEY.test(id) && entry && typeof entry.uid === "string") registry.linkedBy[id] = { uid: entry.uid, name: text(entry.name) };
  }
  for (const [id, raw] of entries(sessions)) {
    const entry = raw as Record<string, unknown> | null;
    if (/^[a-f0-9-]{36}$/.test(id) && entry && typeof entry.uid === "string" && typeof entry.accountId === "string" &&
        typeof entry.expiresAt === "number") {
      registry.sessions[id] = { uid: entry.uid, name: text(entry.name), accountId: entry.accountId, expiresAt: entry.expiresAt };
    }
  }
  return registry;
}
export type BotTarget = { baseUrl: string; token: string; workspaceId: string };

/** The bot's own rule for a workspace id (`GENAIE_WORKSPACE_ID`). */
export const WORKSPACE_ID = /^[A-Za-z0-9_-]{6,40}$/;
export { USERS_COLLECTION };
const CACHE_TTL_MS = 30_000;

/** The registry could not be read. Nothing is shown rather than a guess. */
export class WorkspaceUnavailableError extends BotUnavailableError {
  constructor(detail = "Your workspace could not be loaded. Try again shortly.") {
    super(detail, 503);
    this.name = "WorkspaceUnavailableError";
  }
}

/** The workspace exists but no bot is connected to it yet. */
export class NoBotError extends BotUnavailableError {
  constructor() {
    super("No bot is connected to your workspace yet.", 409);
    this.name = "NoBotError";
  }
}

export function newWorkspaceId(): string {
  // 16 base64url characters: 96 bits, and inside the bot's id pattern.
  return `w${randomBytes(12).toString("base64url")}`;
}

/**
 * The bearer token for one workspace's bot. Derived, not stored: the registry
 * holds no secret, and a bot given another workspace's URL by mistake answers
 * 401 rather than serving the wrong data. The bot holds this exact value as its
 * `CONSOLE_API_TOKEN` (printed by `scripts/workspace-admin.mjs connect-bot`).
 */
export function deriveBotToken(workspaceId: string, secret = process.env.BOT_TOKEN_SECRET?.trim()): string {
  if (!WORKSPACE_ID.test(workspaceId)) throw new WorkspaceUnavailableError("This workspace id is invalid.");
  if (!secret || secret.length < 32) {
    throw new WorkspaceUnavailableError("The console cannot reach workspace bots: BOT_TOKEN_SECRET is not configured.");
  }
  return createHmac("sha256", secret).update(`genaie-bot:${workspaceId}`).digest("base64url");
}

/** Only an https origin, or loopback http outside production. */
export function botOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname) &&
      process.env.NODE_ENV !== "production";
    if ((url.protocol !== "https:" && !loopback) || url.username || url.password || url.search || url.hash ||
        (url.pathname !== "/" && url.pathname !== "")) return null;
    return url.origin;
  } catch { return null; }
}

/** The one access rule: the owner, or someone in the members map. */
export function canAccess(workspace: Pick<Workspace, "ownerUid" | "members">, uid: string): boolean {
  return memberOf(workspace, uid) !== null;
}

/**
 * A registry date as an ISO string. Every one is written with
 * `FieldValue.serverTimestamp()`, so it comes back as a Firestore Timestamp;
 * a document older than the field it is read from simply has none, and a date
 * nobody recorded is never guessed at.
 */
export function registryDate(value: unknown): string | null {
  try {
    const at = value instanceof Date ? value
      : value && typeof value === "object" && typeof (value as { toDate?: unknown }).toDate === "function"
        ? (value as { toDate: () => Date }).toDate()
        : null;
    return at && Number.isFinite(at.getTime()) ? at.toISOString() : null;
  } catch { return null; }
}

function parseWorkspace(id: string, data: DocumentData | undefined): Workspace {
  if (!data || typeof data.ownerUid !== "string") throw new WorkspaceUnavailableError();
  const bot = data.bot && typeof data.bot === "object" ? botOrigin(data.bot.baseUrl) : null;
  // A bot field that is set but unusable is a registry error, not "no bot".
  if (data.bot && !bot) throw new WorkspaceUnavailableError("Your workspace's bot address is invalid.");
  return {
    id, ownerUid: data.ownerUid,
    subscription: data.subscription,
    subscriptionRuntime: data.subscriptionRuntime && typeof data.subscriptionRuntime === "object"
      ? { state: data.subscriptionRuntime.state, detail: data.subscriptionRuntime.detail } : undefined,
    name: typeof data.name === "string" && data.name.trim() ? data.name : "Workspace",
    bot: bot ? { baseUrl: bot } : null,
    onboarding: onboardingOf(data.onboarding, Boolean(bot)),
    createdAt: registryDate(data.createdAt),
    members: parseMembers(data.members, data.ownerUid, registryDate),
    lines: parseLineRegistry(data.lineLinkedBy, data.linkSessions),
    noteActivity: shouldNoteActivity(data, Date.now()),
    botRemovedAt: botRemovedAt(data.onboarding),
  };
}

/**
 * A workspace by id, straight from the registry, or null when there is none.
 * For code that must look at a workspace other than the request's own -- the
 * one someone left to join another -- and decides for itself whether it may.
 */
export async function readWorkspace(id: string): Promise<Workspace | null> {
  if (!WORKSPACE_ID.test(id)) return null;
  const snapshot = await firestoreAdmin().collection("workspaces").doc(id).get();
  if (!snapshot.exists) return null;
  const workspace = parseWorkspace(id, snapshot.data());
  if (await adminOwnsWorkspace(workspace.ownerUid)) workspace.subscriptionExempt = true;
  return workspace;
}

/**
 * A workspace made before onboarding existed has no status. One that already
 * has a bot was set up the old way and is left alone; a stored skip always
 * resumes setup, even with a bot. One without a status or a bot is where a
 * new user would be, so it gets the wizard rather than an empty console.
 */
export function onboardingOf(value: unknown, hasBotAlready: boolean): OnboardingStatus {
  const status = value && typeof value === "object" ? (value as { status?: unknown }).status : undefined;
  if (status === "skipped" || status === "pending") return "pending";
  if (status === "done") return "done";
  return hasBotAlready ? "done" : "pending";
}

/**
 * The signed-in user's workspace id, creating the workspace on first use. One
 * transaction, so two first requests at once cannot create two workspaces.
 */
export async function ensureWorkspace(operator: Operator): Promise<string> {
  const db = firestoreAdmin();
  const userRef = db.collection(USERS_COLLECTION).doc(operator.uid);
  return db.runTransaction(async (transaction) => {
    const user = await transaction.get(userRef);
    const existing = user.get("workspaceId");
    if (user.exists && typeof existing === "string" && WORKSPACE_ID.test(existing)) return existing;
    if (user.exists) throw new WorkspaceUnavailableError();
    const id = newWorkspaceId();
    transaction.create(db.collection("workspaces").doc(id), newWorkspaceDocument(operator));
    transaction.create(userRef, { email: operator.email, workspaceId: id, createdAt: FieldValue.serverTimestamp() });
    return id;
  });
}

function newWorkspaceDocument(operator: Operator) {
  return {
    name: `${operator.name}'s workspace`.slice(0, 120), ownerUid: operator.uid,
    createdAt: FieldValue.serverTimestamp(), bot: null,
    subscription: pendingSubscription(),
    onboarding: { status: "pending", at: FieldValue.serverTimestamp() },
  };
}

/** The workspace a joined user's pointer names, when they joined it by invite. */
function joinedWorkspaceOf(user: { get(field: string): unknown }): string | null {
  const joined = user.get("joined");
  const id = joined && typeof joined === "object" ? (joined as { workspaceId?: unknown }).workspaceId : undefined;
  return typeof id === "string" && id === user.get("workspaceId") ? id : null;
}

/**
 * Give someone who joined a workspace a home of their own again: the one they
 * left to join, if it is still theirs, or else a new empty one. Used when they
 * leave, are removed, or the workspace they joined is deleted.
 *
 * One transaction, and it re-reads before it writes: it moves the pointer only
 * while it still names a workspace they joined by invite and are no longer in
 * (or are leaving, with `leaving`), so two requests at once cannot make two
 * new workspaces, and a pointer they never joined by is never touched.
 * Returns the id the pointer names afterwards, or null if it was not moved.
 */
export async function rehome(operator: Operator, options: { leaving?: string } = {}): Promise<string | null> {
  const db = firestoreAdmin();
  const userRef = db.collection(USERS_COLLECTION).doc(operator.uid);
  const result = await db.runTransaction(async (transaction) => {
    const user = await transaction.get(userRef);
    if (!user.exists) return null;
    const joinedId = joinedWorkspaceOf(user);
    if (!joinedId) return null;
    const joinedRef = db.collection("workspaces").doc(joinedId);
    const joined = await transaction.get(joinedRef);
    const data = joined.data();
    const stillIn = joined.exists && typeof data?.ownerUid === "string" &&
      memberOf({ ownerUid: data.ownerUid, members: parseMembers(data.members, data.ownerUid) }, operator.uid) !== null;
    if (stillIn && options.leaving !== joinedId) return null;
    // An owner never leaves by this road: their workspace would have nobody.
    if (stillIn && data?.ownerUid === operator.uid) return null;

    const previous = user.get("previousWorkspaceId");
    let home: string | null = null;
    if (typeof previous === "string" && WORKSPACE_ID.test(previous) && previous !== joinedId) {
      const snapshot = await transaction.get(db.collection("workspaces").doc(previous));
      if (snapshot.exists && snapshot.get("ownerUid") === operator.uid) home = previous;
    }
    if (stillIn) {
      // The whole map, rewritten: a uid is not a safe field path.
      const members = { ...(data?.members as Record<string, unknown>) };
      delete members[operator.uid];
      transaction.update(joinedRef, { members });
    }
    if (!home) {
      home = newWorkspaceId();
      transaction.create(db.collection("workspaces").doc(home), newWorkspaceDocument(operator));
    }
    transaction.update(userRef, { workspaceId: home, joined: null, previousWorkspaceId: null });
    return home;
  });
  cached.delete(operator.uid);
  return result;
}

type Cached = { at: number; workspace: Workspace };
const globalCache = globalThis as typeof globalThis & { __genaieWorkspaces?: Map<string, Cached> };
const cached = globalCache.__genaieWorkspaces ??= new Map();

export function forgetCachedWorkspaces(): void { cached.clear(); }

/**
 * `fresh` skips the cache: a write's permission check reads the registry as
 * it is now, so a member whose access was just lowered or removed on another
 * instance cannot keep writing for the rest of a cache window.
 */
export async function loadWorkspace(operator: Operator, { fresh = false } = {}): Promise<Workspace> {
  const hit = cached.get(operator.uid);
  if (!fresh && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.workspace;
  let workspace: Workspace | null = null;
  try {
    for (let attempt = 0; attempt < 2 && !workspace; attempt++) {
      const db = firestoreAdmin();
      // Plain reads on the usual path; the transaction only runs for a first visit.
      const user = await db.collection(USERS_COLLECTION).doc(operator.uid).get();
      const pointer = user.get("workspaceId");
      const id = !user.exists ? await ensureWorkspace(operator)
        : typeof pointer === "string" && WORKSPACE_ID.test(pointer) ? pointer : null;
      if (!id) throw new WorkspaceUnavailableError();
      const snapshot = await db.collection("workspaces").doc(id).get();
      const joinedId = user.exists ? joinedWorkspaceOf(user) : null;
      const usable = snapshot.exists ? parseWorkspace(id, snapshot.data()) : null;
      if (usable && canAccess(usable, operator.uid)) {
        workspace = usable;
        if (await adminOwnsWorkspace(workspace.ownerUid)) workspace.subscriptionExempt = true;
        if (joinedId === id && usable.ownerUid !== operator.uid) {
          const joined = user.get("joined") as { onboarding?: unknown };
          workspace.memberOnboarding = onboardingOf(joined.onboarding, false);
        }
        break;
      }
      // Someone who joined this workspace and is no longer in it (or it is
      // gone) goes home. Anyone else's pointer is refused, never followed.
      if (attempt > 0 || joinedId !== id || !await rehome(operator)) throw new WorkspaceUnavailableError();
    }
  } catch (error) {
    if (error instanceof WorkspaceUnavailableError) throw error;
    throw new WorkspaceUnavailableError();
  }
  if (!workspace) throw new WorkspaceUnavailableError();
  cached.set(operator.uid, { at: Date.now(), workspace });
  return workspace;
}

/** After a change to someone's membership, so this instance reads it at once. */
export function forgetCachedWorkspace(uid: string): void { cached.delete(uid); }

/**
 * Request-scoped, like getOperator. Null when nobody is signed in.
 * Read the registry fresh on each request: leaving or being removed on another
 * instance cannot evict this process's cache. Routing and provisioning must
 * agree on the current workspace or a cached bot can advance onboarding into
 * a step that the new workspace sends straight back. React cache still shares
 * this read with every consumer in the same request.
 */
export const getWorkspace = cache(async (): Promise<Workspace | null> => {
  const operator = await getOperator();
  if (!operator) return null;
  const workspace = await loadWorkspace(operator, { fresh: true });
  await noteActivity(workspace);
  return workspace;
});

const globalNoted = globalThis as typeof globalThis & { __genaieActivityNoted?: Map<string, number> };
const noted = globalNoted.__genaieActivityNoted ??= new Map();

/**
 * Write down that somebody is using a workspace whose bot is still on trial,
 * so the sweep (`src/lib/abandoned-bots`) does not take it while they are here.
 * At most every `SEEN_EVERY_MS` per instance: the workspace itself is cached,
 * so without this every request in that window would write. Awaited rather than
 * left running, because a serverless function may be frozen as soon as it has
 * answered; and a failure is only logged, because this must never cost anyone
 * the page they asked for.
 */
export async function noteActivity(workspace: Workspace, now = Date.now()): Promise<void> {
  if (!workspace.noteActivity) return;
  const last = noted.get(workspace.id);
  if (last !== undefined && now - last < SEEN_EVERY_MS) return;
  noted.set(workspace.id, now);
  try {
    await firestoreAdmin().collection("workspaces").doc(workspace.id).update({ lastSeenAt: new Date(now).toISOString() });
  } catch (error) {
    noted.delete(workspace.id);
    console.error("[workspace] could not note activity", {
      workspace: workspace.id, error: error instanceof Error ? error.name : "unknown",
    });
  }
}

export function forgetNotedActivity(): void { noted.clear(); }

/**
 * Where this request's bot calls go. Throws a BotUnavailableError subclass, so
 * every screen that already explains an unreachable bot explains these too.
 */
export async function botTarget(): Promise<BotTarget> {
  const workspace = await getWorkspace();
  if (!workspace) throw new BotUnavailableError("Sign in to continue.", 401);
  return targetForWorkspace(workspace);
}

/** Only call with a workspace freshly authorized for this request. */
export function targetForWorkspace(workspace: Workspace): BotTarget {
  requireSubscription(workspace);
  if (!workspace.bot) throw new NoBotError();
  return { baseUrl: workspace.bot.baseUrl, token: deriveBotToken(workspace.id), workspaceId: workspace.id };
}

/** Whether this workspace has a bot to call. The local development adapter is its own bot. */
export function hasBot(workspace: Pick<Workspace, "bot">): boolean {
  return Boolean(workspace.bot) || BOT_SOURCE === "local";
}

/**
 * For the console's own pages: a workspace still in onboarding goes to the
 * wizard. Only completed setup allows access to console pages.
 *
 * Invitees have their own setup status. Ending it never ends the owner's
 * wizard, and an owner who has finished does not skip an invitee's setup.
 */
export async function requireWorkspace({ allowExpired = false }: { allowExpired?: boolean } = {}): Promise<Workspace> {
  const workspace = await getWorkspace();
  if (!workspace) redirect("/login");
  if (allowExpired) return workspace;
  if (!workspaceSubscriptionState(workspace).allowed) redirect("/subscription");
  if (workspace.memberOnboarding === "pending" ||
      (workspace.memberOnboarding === undefined && workspace.onboarding === "pending" && runsWorkspace(workspace, (await getOperator())?.uid))) redirect("/onboarding");
  return workspace;
}

/** The owner or an admin. Membership itself was checked when it was loaded. */
function runsWorkspace(workspace: Workspace, uid: string | undefined): boolean {
  return uid !== undefined && canManageMembers(memberOf(workspace, uid));
}

/**
 * For pages that only make sense with a bot behind them (a campaign, the new
 * campaign form): without one there is nothing to show, so they go home, where
 * the page says what to do first.
 */
export async function requireBot(): Promise<Workspace> {
  const workspace = await requireWorkspace();
  if (!hasBot(workspace)) redirect("/");
  return workspace;
}

/**
 * Record how onboarding ended for the signed-in user's own workspace. Only
 * ever forward: completing setup also replaces a historical skipped status.
 */
export async function finishOnboarding(): Promise<void> {
  const operator = await getOperator();
  const workspace = operator ? await loadWorkspace(operator, { fresh: true }) : null;
  if (!operator || !workspace) throw new WorkspaceUnavailableError("Sign in to continue.");
  if (workspace.memberOnboarding !== undefined) {
    // Re-read the pointer inside the write: accepting a different invite in
    // another tab must not finish that new workspace's setup by accident.
    const db = firestoreAdmin();
    const ref = db.collection(USERS_COLLECTION).doc(operator.uid);
    await db.runTransaction(async (transaction) => {
      const user = await transaction.get(ref);
      const joined = user.get("joined") as { onboarding?: unknown } | undefined;
      if (joinedWorkspaceOf(user) !== workspace.id) throw new WorkspaceUnavailableError("Your workspace changed. Reload and try again.");
      if (onboardingOf(joined?.onboarding, false) !== "pending") return;
      transaction.update(ref, { "joined.onboarding": { status: "done", at: FieldValue.serverTimestamp() } });
    });
    cached.delete(operator.uid);
    return;
  }
  if (workspace.onboarding !== "pending" || !runsWorkspace(workspace, operator.uid)) return;
  // A finished wizard is what keeps a console-built bot (`src/domains/abandoned-bot`).
  await firestoreAdmin().collection("workspaces").doc(workspace.id)
    .update({ onboarding: { status: "done", at: FieldValue.serverTimestamp() },
              activatedAt: new Date().toISOString() });
  cached.delete(operator.uid);
}

/**
 * A workspace made before onboarding existed reads as `pending` only while it
 * has no bot. Before its bot is created, write that down, or the wizard would
 * end itself the moment the bot arrived. Does nothing when a status is stored.
 */
export async function holdOnboardingOpen(workspace: Workspace): Promise<void> {
  if (workspace.onboarding !== "pending" || workspace.bot) return;
  const db = firestoreAdmin();
  const ref = db.collection("workspaces").doc(workspace.id);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists || snapshot.get("onboarding") !== undefined) return;
    transaction.update(ref, { onboarding: { status: "pending", at: FieldValue.serverTimestamp() } });
  });
}

/** A stable, non-secret label for browser drafts tied to one workspace's bot. */
export function draftScope(workspace: Workspace): string {
  return createHash("sha256").update(`${workspace.id}\n${workspace.bot?.baseUrl ?? "local"}`).digest("hex").slice(0, 16);
}

/**
 * The bot says which workspace it serves (`writes.workspace`). Before anything
 * is created on it, that must be the workspace this user owns: a derived token
 * already makes a wrong URL fail, and this catches a bot started with the wrong
 * GENAIE_WORKSPACE_ID.
 */
export function botServesWorkspace(reported: unknown, workspace: Workspace): boolean {
  return reported === workspace.id;
}
