import { clockLabel, slotLabel, worstCaseRunSeconds } from "@/src/lib/format";
import { groupLine, lineWithheld, type LineAvailabilityMap } from "@/src/domains/line-availability";
import type { Overview, ScheduleRequest, ScheduleSaveResult, ScheduleEntry } from "@/src/lib/types";

/**
 * The campaign day: the slots, where each run ends, what is running, and the
 * per-line overlap rule.
 *
 * Pure on purpose, and deliberately free of `@/src/lib/bot-client`. The
 * Schedule screen's timeline is a client component — a bar on it is dragged to
 * a new time — so everything it recomputes while dragging has to be reachable
 * from the browser bundle, which the bot adapters (`node:child_process`) are
 * not. `src/domains/console` re-exports all of it.
 */

/**
 * Campaign slots ordered through the day, used by Overview and Schedule.
 *
 * A switched-off campaign is left out rather than drawn faintly: the timeline
 * feeds the per-line overlap rule, and a campaign that installs no cron can
 * neither occupy a slot nor collide with one. The Campaigns screen is where it
 * is still listed, marked off.
 */
export function daySlots(overview: Overview) {
  return overview.campaigns
    .filter((campaign) => campaign.enabled && campaign.hour !== null && campaign.scheduleMinutes !== null)
    .map((campaign) => ({
      slug: campaign.slug,
      name: campaign.name,
      time: campaign.scheduleMinutes === undefined ? slotLabel(campaign) : clockLabel(campaign.scheduleMinutes!),
      minutes: campaign.scheduleMinutes ?? (campaign.hour ?? 0) * 60 + (campaign.minute ?? 0),
      targetCount: campaign.targetCount,
      accounts: campaign.accounts,
      ...(campaign.deliveryMode ? { deliveryMode: campaign.deliveryMode } : {}),
      ...(campaign.delivery ? { delivery: campaign.delivery } : {}),
      ...(campaign.scheduleEdit ? { scheduleEdit: campaign.scheduleEdit } : {}),
    }))
    .sort((a, b) => a.minutes - b.minutes);
}

export type DaySlot = ReturnType<typeof daySlots>[number] & Partial<ScheduleEntry> & {
  /** Set by `postingSlots` only: the groups this run will not post to because
   *  their line is disconnected, already taken out of `targetCount` and
   *  `accounts`. Absent when every group's line is posting or cannot be told. */
  withheld?: { groups: number; lines: string[] };
};

export function slotKey(slot: Pick<DaySlot, "slug" | "entryId">) {
  return `${slot.slug}:${slot.entryId ?? "primary"}`;
}

export function activeSlot(slot: DaySlot) {
  return !slot.paused && !slot.skipped && !slot.deleted && slot.campaignEnabled !== false;
}

/**
 * The slots as they will actually run with the lines as they are now.
 *
 * Just before sending, the bot takes one look at its lines and defers every
 * group whose line is not connected, without spending a send gap on it
 * (`promo_broadcast.py`). A disconnected line's groups therefore make a run
 * shorter, and the bar, the end time and the overlap rule all have to say so.
 *
 * The same join and the same rule as the Groups page (`lineWithheld`), so the
 * groups the console hides are exactly the ones the timeline stops counting. A
 * pause keeps its full bar for the same reason it keeps its groups listed, and
 * a line the console cannot read changes nothing.
 */
export function postingSlots(slots: DaySlot[], map: LineAvailabilityMap | null | undefined): DaySlot[] {
  if (!map?.readable) return slots;
  return slots.map((slot) => {
    const lines = Object.keys(slot.accounts).filter((id) => slot.accounts[id] > 0 && lineWithheld(groupLine(map, id)));
    if (!lines.length) return slot;
    const groups = lines.reduce((total, id) => total + slot.accounts[id], 0);
    const accounts = Object.fromEntries(Object.entries(slot.accounts).filter(([id]) => !lines.includes(id)));
    return { ...slot, accounts, targetCount: Math.max(0, slot.targetCount - groups), withheld: { groups, lines } };
  });
}

/** Every group this run had is on a disconnected line, so it posts nothing. */
export function allWithheld(slot: DaySlot) {
  return Boolean(slot.withheld) && slot.targetCount === 0;
}

/** Will send something: switched on for today and not wholly withheld. A run
 *  with nothing to post neither runs, comes next, nor collides -- and must not
 *  fall back onto the `default` line in `clashes` once its own lines are gone. */
export function posts(slot: DaySlot) {
  return activeSlot(slot) && !allWithheld(slot);
}

/** Unreadable acknowledgements must not clear a draft, including acknowledgements
 * reconstructed from a fresh read after a timeout. */
export function isScheduleSaveResult(value: unknown, input: ScheduleRequest): value is ScheduleSaveResult {
  const rows = (value as ScheduleSaveResult | null)?.campaigns;
  const validMinute = (minute: unknown) => Number.isInteger(minute) && Number(minute) >= 0 && Number(minute) < 1440;
  return Array.isArray(rows) && rows.length === input.changes.length &&
    new Set(rows.map((row) => row?.slug)).size === rows.length && rows.every((row) => {
      if (!row || !validMinute(row.minutes)) return false;
      const change = input.changes.find(({ slug }) => slug === row.slug);
      if (!change) return false;
      const [hour, minute] = change.time.split(":").map(Number);
      const edit = row.scheduleEdit;
      return row.minutes === hour * 60 + minute && Boolean(edit) &&
        typeof edit.revision === "string" && /^[a-f0-9]{64}$/.test(edit.revision) &&
        typeof edit.editable === "boolean" && ["ready", "pending"].includes(edit.status) &&
        (edit.confirmedMinutes === null || validMinute(edit.confirmedMinutes)) &&
        (edit.status !== "ready" || edit.confirmedMinutes === row.minutes);
    });
}

/**
 * When a slot's worst case is over, in minutes since midnight. The overlap rule
 * and the running marker have to agree on where a run ends, so both ask here.
 */
export function runEndsAt(slot: DaySlot) {
  return slot.minutes + runDurationSeconds(slot) / 60;
}

export function runDurationSeconds(slot: DaySlot) {
  return slot.delivery?.windowSeconds ?? worstCaseRunSeconds(slot.targetCount);
}

/**
 * Slots whose worst case still covers `nowMinutes`. The window is half-open, so
 * a run is marked from its own start minute and released the minute its worst
 * case expires. More than one slot can come back — that is exactly the overlap
 * the Schedule banner warns about, and hiding it here would contradict it.
 */
export function runningNow(slots: DaySlot[], nowMinutes: number) {
  return slots.filter((slot) => posts(slot) && slot.minutes <= nowMinutes && nowMinutes < runEndsAt(slot));
}

/** The first slot still to start, or undefined once the day's last one has. */
export function nextUp(slots: DaySlot[], nowMinutes: number) {
  return slots.filter(posts).filter((slot) => slot.minutes > nowMinutes).sort((first, second) => first.minutes - second.minutes)[0];
}

/**
 * The main line for display: the one carrying most of its groups. Overlap
 * checks consider every participating line, including minority lines.
 *
 * This is not quite the question the bar's colour asks — that one is only
 * "ads or not" — and the two can part company for a campaign whose largest
 * line is a third one. Changing the colour is a separate decision.
 */
export function lineOf(slot: DaySlot) {
  return Object.entries(slot.accounts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "default";
}

/**
 * The lines a run actually posts from: every line carrying at least one of its
 * groups. A slot naming none falls back to the default line, which is what the
 * bot does for a group whose doc has no `account` (`promo_broadcast.py`
 * DEFAULT_ACCOUNT).
 */
export function linesOf(slot: DaySlot): string[] {
  const named = Object.entries(slot.accounts).filter(([, count]) => count > 0).map(([line]) => line);
  return named.length ? named : ["default"];
}

/**
 * How many groups this run posts to on one line -- that is, the messages it
 * puts on that WhatsApp number.
 *
 * `targetCount` is the run's total across every line it uses, so it overstates
 * any single line's load and must never stand in for this. A campaign split 88
 * default / 15 ads is one run of 103 but two very different loads, and reading
 * the total as the line's load is what made the overlap card report the ads
 * line as badly as the default one.
 */
export function sendsOn(slot: DaySlot, line: string): number {
  const named = Object.entries(slot.accounts).filter(([, count]) => count > 0);
  if (!named.length) return line === "default" ? slot.targetCount : 0;
  return slot.accounts[line] ?? 0;
}

/**
 * The minutes a run occupies, worst case. The end is open-ended on purpose: a
 * run starting late in the day can still be posting after midnight, and the
 * callers that care wrap it themselves rather than having it silently clipped.
 */
export function busyWindow(slot: DaySlot): [number, number] {
  return [slot.minutes, runEndsAt(slot)];
}

export type Clash = {
  /** The line both runs put messages on. */
  account: string;
  /** The run that is still going. */
  current: DaySlot;
  /** The run it would be going into. */
  next: DaySlot;
  /** Minutes since midnight at which `current`'s worst case ends. May run past
   *  1440 for a run that bleeds over midnight. */
  finishes: number;
  /** Messages each run puts on THIS line, which is what decides whether the
   *  collision matters. A pair meeting on a line they each touch twice is not
   *  the same event as one meeting on a line carrying ninety groups. */
  sends: number;
  nextSends: number;
  /** Both runs are the same campaign. Its later entry finds the per-campaign
   *  run lock taken (`console_campaigns.py` flock) and posts nothing at all --
   *  a silent miss, not a doubled send rate, so it is reported apart. */
  selfCollision: boolean;
};

/**
 * Two runs that share a WhatsApp line must not be in flight together: the
 * 20-60 s spacing the engine applies is per run, not per line, so two
 * overlapping runs interleave and halve the line's effective gap. That is the
 * mechanism behind a line being limited, and the bot says so in its own words
 * (`deploy/gateway_campaigns.py` `problems`), which this mirrors:
 *
 * - runs are grouped by line, and only the lines a run actually posts from
 *   count -- two campaigns on disjoint lines never collide, however close
 *   their times;
 * - each run is compared with the next one on that line, the last wrapping
 *   round to the first, because a run late in the day can still be posting
 *   after midnight;
 * - a campaign meeting its OWN next entry is a different fault and is marked
 *   as such, reported once rather than once per shared line.
 *
 * Only adjacent pairs are compared, so one long run swallowing two later slots
 * is reported once -- as the collision an operator has to fix first.
 *
 * The slots are sorted here rather than taken on trust: `daySlots` returns them
 * in order, but a time being dragged on the Schedule screen can cross its
 * neighbour, and comparing that unsorted would quietly miss the clash.
 *
 * How much a clash matters is deliberately left to the caller, which has the
 * `sends` counts to weigh it with; reporting is not judging.
 */
export function clashes(slots: DaySlot[]): Clash[] {
  const perAccount = new Map<string, DaySlot[]>();
  for (const slot of slots.filter(posts).sort((a, b) => a.minutes - b.minutes)) {
    for (const account of linesOf(slot)) {
      perAccount.set(account, [...(perAccount.get(account) ?? []), slot]);
    }
  }

  const found: Clash[] = [];
  const reportedSelf = new Set<string>();
  for (const [account, accountSlots] of perAccount) {
    if (accountSlots.length < 2) continue;
    for (let index = 0; index < accountSlots.length; index += 1) {
      const current = accountSlots[index];
      const wraps = index === accountSlots.length - 1;
      const next = wraps ? accountSlots[0] : accountSlots[index + 1];
      const finishes = runEndsAt(current);
      if (finishes <= next.minutes + (wraps ? 1440 : 0)) continue;
      // Trial lines arbitrate overlapping campaigns at dispatch time.
      if (current.delivery || next.delivery || current.deliveryMode === "spread" || next.deliveryMode === "spread") continue;
      const selfCollision = current.slug === next.slug;
      // Said once for the campaign, not once for each line it happens to share
      // with itself: the run lock is per campaign, so the miss is too.
      if (selfCollision) {
        if (reportedSelf.has(current.slug)) continue;
        reportedSelf.add(current.slug);
      }
      found.push({ account, current, next, finishes, selfCollision,
        sends: sendsOn(current, account), nextSends: sendsOn(next, account) });
    }
  }
  return found;
}

/**
 * The same slots at drafted start times, ordered and relabelled as the server
 * would have produced them. Every live recalculation on the Schedule screen —
 * the overlap banner, the running marker, what is next — runs through this, so
 * a dragged bar cannot be read on a different shape from a saved one.
 */
export function withTimes(slots: DaySlot[], times: Record<string, number>): DaySlot[] {
  return slots
    .map((slot) => {
      const minutes = times[slot.slug];
      if (minutes === undefined || minutes === slot.minutes) return slot;
      return { ...slot, minutes, time: clockLabel(minutes) };
    })
    .sort((a, b) => a.minutes - b.minutes);
}
