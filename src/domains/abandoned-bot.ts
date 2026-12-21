import { parseRun, type ProvisionRun } from "./provision-run";
import { subscriptionManaged } from "./subscription.mjs";

/**
 * When a bot this console built is taken back because its owner left before
 * finishing setup.
 *
 * A console-built bot is a Railway service and a volume, billed to whoever runs
 * this console, and sign-up is open. So a bot is kept only once its workspace is
 * *activated*: a WhatsApp line connected and a campaign made, by the wizard or
 * from the pages. Until then, a workspace nobody has used for `IDLE_MS` loses
 * its bot and goes back to the start of onboarding, and so does one still not
 * activated `CAP_MS` after its bot was started, which is what a tab left open
 * for days would otherwise keep alive.
 *
 * Kept pure: the sweep (`src/lib/abandoned-bots`) and the activity stamp
 * (`src/lib/workspace`) both decide from these, on a stored document.
 */

/** No request from the workspace for this long counts as having left. */
export const IDLE_MS = 30 * 60_000;
/** How long a bot may stay unactivated, whether or not anyone is there. */
export const CAP_MS = 24 * 60 * 60_000;
/** How often a request writes `lastSeenAt` down. Well inside `IDLE_MS`. */
export const SEEN_EVERY_MS = 5 * 60_000;

export type AbandonReason = "idle" | "cap";

/** The workspace document fields these rules read. */
export type SetupFields = {
  subscription?: unknown;
  onboarding?: unknown;
  activatedAt?: unknown;
  lastSeenAt?: unknown;
  provisioning?: unknown;
};

const stampOf = (value: unknown): number | null => {
  if (typeof value !== "string" || value.length > 40) return null;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : at;
};

/**
 * Whether the workspace has finished setting up, as stored. A finished wizard
 * counts: it cannot end without a campaign made on a connected line, and that
 * is what keeps every workspace that finished before this existed safe without
 * a backfill.
 */
export function activated(data: SetupFields): boolean {
  if (stampOf(data.activatedAt) !== null) return true;
  const status = data.onboarding && typeof data.onboarding === "object"
    ? (data.onboarding as { status?: unknown }).status : undefined;
  return status === "done";
}

/** The run behind a bot this console built, or null for one connected by hand. */
export function consoleRun(data: SetupFields): ProvisionRun | null {
  return parseRun(data.provisioning);
}

/**
 * Why this workspace's bot should go now, or null if it stays.
 *
 * Only a workspace with a run record is ever a candidate: that is what says
 * this console built the bot. One connected by hand has no record, and is never
 * this module's to take.
 */
export function abandonment(data: SetupFields, now: number): AbandonReason | null {
  if (subscriptionManaged(data)) return null;
  if (activated(data)) return null;
  const run = consoleRun(data);
  if (!run) return null;
  const started = Date.parse(run.startedAt);
  if (now - started >= CAP_MS) return "cap";
  // A run started after the last request has its start as the last sign of
  // life: the person who pressed the button was there.
  const seen = Math.max(started, stampOf(data.lastSeenAt) ?? started);
  return now - seen >= IDLE_MS ? "idle" : null;
}

/**
 * Whether a request should write `lastSeenAt` now. Only a workspace with a bot
 * still on trial needs the stamp, and at most every `SEEN_EVERY_MS`, so an
 * activated workspace never pays a write for it.
 */
export function shouldNoteActivity(data: SetupFields, now: number): boolean {
  if (subscriptionManaged(data)) return false;
  if (activated(data) || !consoleRun(data)) return false;
  const seen = stampOf(data.lastSeenAt);
  return seen === null || now - seen >= SEEN_EVERY_MS;
}

/** What the wizard's bot step says to someone whose bot was taken back. */
export const BOT_REMOVED_NOTE =
  "Your earlier bot was removed because setup wasn't finished. Creating it again takes a few minutes.";

/** When the sweep last took this workspace's bot back, for the wizard to say so. */
export function botRemovedAt(onboarding: unknown): string | null {
  const value = onboarding && typeof onboarding === "object"
    ? (onboarding as { botRemovedAt?: unknown }).botRemovedAt : undefined;
  return stampOf(value) === null ? null : value as string;
}
