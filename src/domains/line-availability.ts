/**
 * Whether a WhatsApp line is posting, and what the rest of the console may
 * conclude from that about the groups on it.
 *
 * A line's state lives only in the gateway, read live through `/api/accounts`.
 * A group's record lives in the bot's index and names its line in one string,
 * `group.account`. Nothing joined the two, so a paused or disconnected line's
 * groups still read `Active`, still offered a tick box, and still turned up in
 * every "Add groups" picker -- the console claiming an availability it could
 * not back.
 *
 * Pure on purpose, and free of `@/src/lib/bot-client`: every screen that shows
 * groups is a client component, so the join has to be reachable from the
 * browser bundle. `src/domains/console` re-exports all of it, exactly as it
 * does for `src/domains/group-filter`.
 *
 * `label` and `tone` are the line's own status, the pill the Lines page has
 * always drawn. `standing` is the separate axis: what another screen is
 * allowed to conclude. They are apart because "Connecting" and "Disconnected"
 * are different things to say about a line and the same thing to say about its
 * groups -- neither posts.
 */

import { lineRows } from "@/src/domains/line-edit";
import type { WhatsAppAccount } from "@/src/lib/account-types";

export type LineStanding =
  | "posting"
  | "paused"
  | "connecting"
  | "offline"
  | "unlinked"
  | "unknown";

export type LineAvailability = {
  /** Unchanged from the Lines page: Connected, Paused, Pausing…, Connecting,
   *  Disconnected, Unlinked, Status unavailable. */
  label: string;
  /** One of the `.pill-*` tones, or "" for the neutral pill. Deliberately the
   *  SAME tone wherever a line is named, so the Lines page and a group's row
   *  cannot disagree about how serious a thing is. Severity between a pause
   *  and a fault is carried by the words and by what gets hidden. */
  tone: string;
  standing: LineStanding;
};

/** What deciding a standing needs, so `WhatsAppAccount` fits and nothing else
 *  has to be invented. */
export type LineStatus = Pick<WhatsAppAccount, "enabled" | "linked" | "running" | "connected" | "recovery">;

/**
 * The gateway could not say: `connected: null`, a failed read, or a line it
 * does not report at all.
 *
 * This is NOT "not posting". The gateway goes into overnight standby (waking
 * 05:45 Africa/Algiers) and answers 409 while another line action runs, so
 * "cannot tell" has to leave every screen exactly as it was -- the same rule
 * the read model already states for every field an older bot omits.
 */
export const LINE_UNKNOWN: LineAvailability = {
  label: "Status unavailable",
  tone: "",
  standing: "unknown",
};

/**
 * The branch order is the one the Lines page kept to itself, unchanged.
 *
 * It matters on its own: a paused line reports `connected: false` as well, so
 * `enabled` has to be asked about before `connected`, or every pause would
 * read as a disconnection.
 */
export function lineAvailability(account: LineStatus | undefined, unreadable = false): LineAvailability {
  if (unreadable || !account) return LINE_UNKNOWN;
  if (account.linked === false) return { label: "Unlinked", tone: "pill-warning", standing: "unlinked" };
  if (!account.enabled && account.running === false) return { label: "Paused", tone: "pill-warning", standing: "paused" };
  if (!account.enabled) return { label: "Pausing…", tone: "pill-warning", standing: "paused" };
  const recovery = account.recovery?.state;
  if (recovery && recovery !== 'healthy') {
    const labels = { retrying: 'Reconnecting', cooldown: 'Cooling down', auth_required: 'Login required',
      conflict: 'Session conflict', compatibility_error: 'Connection rejected', restricted: 'Restricted', unavailable: 'Recovery unavailable' };
    return { label: labels[recovery], tone: 'pill-warning', standing: recovery === 'retrying' ? 'connecting' : 'offline' };
  }
  if (account.connected === null) return LINE_UNKNOWN;
  if (account.connected) return { label: "Connected", tone: "pill-success", standing: "posting" };
  return account.running
    ? { label: "Connecting", tone: "pill-warning", standing: "connecting" }
    : { label: "Disconnected", tone: "pill-warning", standing: "offline" };
}

export type LineAvailabilityMap = {
  /** A Map rather than an object: the keys are group-supplied line names, and
   *  a group pointing at `toString` must miss, not find a function. */
  lines: ReadonlyMap<string, LineAvailability>;
  /** False until the first good read. Every lookup is then `LINE_UNKNOWN`, so
   *  a console that has not heard from the gateway behaves as it always did. */
  readable: boolean;
  observedAt: string | null;
};

export const NO_LINE_AVAILABILITY: LineAvailabilityMap = {
  lines: new Map(),
  readable: false,
  observedAt: null,
};

/**
 * Every line the gateway reported, with the phantom `default` left out.
 *
 * A bot with no accounts configured still reports one called `default`
 * (`isPhantomLine`), and a line the gateway invented is not evidence about
 * anything -- so a group pointing at it has to read "cannot tell" rather than
 * "disconnected". Going through `lineRows` makes this the third consumer of
 * that one rule instead of a second copy of it.
 */
export function lineAvailabilities(
  payload: { observedAt?: unknown; accounts?: readonly WhatsAppAccount[] } | null | undefined,
  configured?: readonly { id: string }[] | null,
): LineAvailabilityMap {
  if (!payload || !Array.isArray(payload.accounts)) return NO_LINE_AVAILABILITY;
  const { hidden } = lineRows(payload.accounts, configured ?? undefined);
  const phantom = new Set(hidden.map((account) => account.id));
  const lines = new Map<string, LineAvailability>();
  for (const account of payload.accounts) {
    if (!account || typeof account.id !== "string" || phantom.has(account.id)) continue;
    lines.set(account.id, lineAvailability(account));
  }
  return {
    lines,
    readable: true,
    observedAt: typeof payload.observedAt === "string" ? payload.observedAt : null,
  };
}

/** A group's line. One the map does not hold -- absent from the gateway,
 *  phantom, or never read -- is `LINE_UNKNOWN`, which changes no screen. */
export function groupLine(map: LineAvailabilityMap | null | undefined, account: string): LineAvailability {
  if (!map?.readable) return LINE_UNKNOWN;
  // An empty account is a caller saying it does not know which line a group is
  // on, not a line named "". A guessed id would borrow a real line's state, so
  // this answers unknown and nothing is hidden or blocked on it.
  if (!account) return LINE_UNKNOWN;
  return map.lines.get(account) ?? LINE_UNKNOWN;
}

/** The console can prove this line is posting nothing right now. Says what a
 *  row shows; says nothing about what may be configured. */
export function lineStopped(line: LineAvailability) {
  return line.standing !== "posting" && line.standing !== "unknown";
}

/**
 * Keep this line's groups out of the lists whose whole purpose is offering
 * somewhere to post, and out of the Groups table unless asked for.
 *
 * A pause is deliberate and one click on `/lines` undoes it, so building a
 * campaign toward a line you are about to start is legitimate and its groups
 * stay offered, marked. A disconnection is a fault nobody chose, and offering
 * those groups is the lie this module exists to stop. "Connecting" counts as
 * disconnected: `connected: false` is not connected whichever label the line
 * wears, and a worker that is up and retrying still posts nothing.
 */
export function lineWithheld(line: LineAvailability) {
  return line.standing === "connecting" || line.standing === "offline" || line.standing === "unlinked";
}

/** One sentence for a title, a note or a banner. Null when there is nothing to
 *  say, which is both "posting" and "cannot tell". */
export function lineReason(id: string, line: LineAvailability): string | null {
  switch (line.standing) {
    case "paused":
      return `${id} is paused, so nothing posts from it. Start it on WhatsApp lines.`;
    case "connecting":
      return `${id} is not connected, so nothing posts from it yet.`;
    case "offline":
      return `${id} is disconnected, so nothing posts from it. Check its recovery status on WhatsApp lines.`;
    case "unlinked":
      return `${id} has no WhatsApp login, so nothing posts from it. Link it on WhatsApp lines.`;
    default:
      return null;
  }
}

/** The suffix a row wears in a list: "line paused", "line disconnected". */
export function lineNote(line: LineAvailability): string | null {
  if (!lineStopped(line)) return null;
  return `line ${line.label.replace(/…$/, "").toLowerCase()}`;
}

/** `groupCount` is null when nothing could be counted, which is a different
 *  thing from zero and must not be printed as one. */
export type StoppedLine = { id: string; line: LineAvailability; groupCount: number | null };

/**
 * The lines that are posting nothing, each with the EXACT number of groups it
 * holds.
 *
 * The count comes from the `lines` view's own `groupCount`, never from the rows
 * on screen: the Groups table pages as you scroll, so a figure counted there
 * would depend on how far somebody got.
 */
export function stoppedLines(
  map: LineAvailabilityMap,
  summaries?: readonly { id: string; groupCount: number }[] | null,
): StoppedLine[] {
  if (!map.readable) return [];
  const counts = new Map((summaries ?? []).map((line) => [line.id, line.groupCount]));
  return [...map.lines]
    .filter(([, line]) => lineStopped(line))
    .map(([id, line]) => ({ id, line, groupCount: counts.get(id) ?? null }));
}

/**
 * Every line the workspace has: the ones the gateway reported, the phantom
 * aside, plus any the bot has configured that the gateway has not mentioned.
 *
 * The union matters because the two stores can disagree -- a line configured
 * before it was ever linked exists for the bot and not yet for the gateway --
 * and a count of lines has to include it.
 */
export function lineIds(
  map: LineAvailabilityMap,
  summaries?: readonly { id: string }[] | null,
): string[] {
  return [...new Set([...map.lines.keys(), ...(summaries ?? []).map((line) => line.id)])];
}

/** How many of the rows already loaded a disconnected line is holding back.
 *  Scoped to what is loaded, and every caller says so on screen. */
export function withheldCount(
  groups: readonly { account: string }[],
  map: LineAvailabilityMap | null | undefined,
) {
  return groups.filter((group) => lineWithheld(groupLine(map, group.account))).length;
}
