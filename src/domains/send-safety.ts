import { campaignTitle, clockLabel, fastestRunSeconds, plural } from "@/src/lib/format";
import { posts, busyWindow, runDurationSeconds, clashes, linesOf, sendsOn, slotKey } from "@/src/domains/schedule";
import type { DaySlot } from "@/src/domains/schedule";

/**
 * What a WhatsApp line can be scheduled to do without being limited.
 *
 * Two jobs, kept in one module because they answer the same question from
 * different ends:
 *
 * - `blockedRanges` / `nearestAllowed` stop an unsafe time being *chosen*. The
 *   Schedule timeline runs them while a bar is dragged, so a run jumps over the
 *   times that would stack it on top of another run sharing a line.
 * - `sendSafety` reports what position cannot fix -- a line's volume for the
 *   day, its peak hour, a schedule already saved unsafely.
 *
 * Pure and free of `node:` imports for the same reason `schedule.ts` is: the
 * timeline is a client component and recomputes this on every pointer frame.
 */

/**
 * WhatsApp publishes no sending limit for unofficial automation -- its terms
 * prohibit automation outright -- so none of these is a rule read off a spec
 * sheet. They are a judgement, and here is what it rests on:
 *
 * - The official WhatsApp Business Platform starts a new sender at 250 unique
 *   recipients per 24 h, then 1k / 10k / 100k.
 * - Operator guidance for an unofficial number converges on roughly 10-20 a day
 *   while new, 50-100 after two or three weeks, and treats ~200 a day as the
 *   ceiling; hourly estimates land between 15 and 40. Block and report rate is
 *   widely said to matter more than volume alone.
 * - These sends go to groups, not to strangers' inboxes, which is a milder
 *   profile than cold DMs. There is no better public figure for it, and the
 *   default line was limited anyway, which is the one hard data point we have.
 * - The engine's own pacing is the firmest anchor: `promo_broadcast.py` spaces
 *   sends 20-60 s apart with a 12 s allowance each, so ONE run already paces a
 *   line at roughly 57-112 messages an hour before anything overlaps it. The
 *   guardrail is therefore about not stacking runs on a line, not about slowing
 *   a single run down.
 *
 * Tune them here. Moving them into Settings needs a genaebot config field and
 * an `operator_writer.EDITABLE` entry, which would block the console on a bot
 * release.
 */
export const SEND_SAFETY_LIMITS = {
  /** The engine's own lower bound (`DEFAULT_SEND_DELAY_MIN`). Below this the
   *  spacing the pacing exists to provide is gone. */
  minEffectiveGapSeconds: 20,
  /** Quiet time a line gets between two runs, so one does not run straight
   *  into the next and read as a single unbroken burst. */
  quietGapMinutes: 30,
  hourlyCaution: 40,
  hourlyDanger: 60,
  dailyCaution: 150,
  dailyDanger: 250,
  /** Hours a line may be busy, bridging gaps shorter than `quietGapMinutes`,
   *  before it stops looking like a person with a phone. */
  continuousHours: 6,
  /** A line both runs barely touch is not worth blocking a whole day over: two
   *  campaigns meeting on a line they put two groups each on cannot move its
   *  send rate. Without this the ads line, which carries a handful of groups
   *  for most campaigns, would forbid nearly every time of day. */
  trivialSends: 2,
  /** Groups below which a single caption is not worth mentioning. */
  captionFloor: 20,
};

export type SendSafetyLimits = typeof SEND_SAFETY_LIMITS;

const DAY = 1440;
/** The grid the timeline already snaps to, so a jumped-to time lands on it. */
const STEP = 5;

/** "the default line", the wording the Schedule screen already uses. `opening`
 *  capitalises it for a sentence that starts with it. */
export function lineLabel(line: string, opening = false) {
  return `${opening ? "The" : "the"} ${line} line`;
}

/** A span of start minutes a run may not take, and the run that forbids it. */
export type BlockedRange = {
  from: number;
  to: number;
  line: string;
  because: DaySlot;
};

/** Clip a span onto the day, splitting one that crosses midnight. A span
 *  covering the whole day collapses to it rather than wrapping onto itself. */
function wrapSpan(from: number, to: number): [number, number][] {
  if (to - from >= DAY) return [[0, DAY]];
  const shift = (value: number) => ((value % DAY) + DAY) % DAY;
  const start = shift(from);
  const end = start + (to - from);
  return end <= DAY ? [[start, end]] : [[start, DAY], [0, end - DAY]];
}

/**
 * The start minutes `slot` may not be moved to, because taking one would put it
 * in flight at the same time as another run that shares a line with it.
 *
 * The rule in one line: `slot` must finish at least `quietGapMinutes` before
 * the other run starts, or start at least `quietGapMinutes` after it ends. As a
 * span of forbidden starts that is `(otherStart - myDuration - gap,
 * otherEnd + gap)`, open at both ends -- landing exactly on an edge is legal.
 *
 * Lines are compared by intersection, which is the whole point: two campaigns
 * posting to groups on *different* numbers do not constrain each other at all
 * and may sit at the same minute.
 */
export function blockedRanges(
  slot: DaySlot,
  others: DaySlot[],
  limits: SendSafetyLimits = SEND_SAFETY_LIMITS,
): BlockedRange[] {
  if (!posts(slot)) return [];
  const duration = runDurationSeconds(slot) / 60;
  const mine = linesOf(slot);
  const key = slotKey(slot);
  const ranges: BlockedRange[] = [];

  for (const other of others) {
    if (slotKey(other) === key || !posts(other)) continue;
    if (slot.delivery || other.delivery || slot.deliveryMode === "spread" || other.deliveryMode === "spread") continue;
    const [start, end] = busyWindow(other);
    for (const line of linesOf(other)) {
      if (!mine.includes(line)) continue;
      if (sendsOn(slot, line) <= limits.trivialSends && sendsOn(other, line) <= limits.trivialSends) continue;
      for (const [from, to] of wrapSpan(start - duration - limits.quietGapMinutes, end + limits.quietGapMinutes)) {
        ranges.push({ from, to, line, because: other });
      }
    }
  }
  return ranges.sort((first, second) => first.from - second.from || first.to - second.to);
}

/** The spans of the day left over, as closed intervals of legal start minutes.
 *  A range's own edges are legal, so a free span runs up to the next range's
 *  `from` and resumes at its `to`. */
export function freeSpans(ranges: BlockedRange[], last = DAY - STEP): [number, number][] {
  const merged: [number, number][] = [];
  for (const { from, to } of [...ranges].sort((a, b) => a.from - b.from)) {
    const tail = merged[merged.length - 1];
    if (tail && from <= tail[1]) tail[1] = Math.max(tail[1], to);
    else merged.push([from, to]);
  }
  const free: [number, number][] = [];
  let cursor = 0;
  for (const [from, to] of merged) {
    if (from > cursor) free.push([cursor, Math.min(from, last)]);
    cursor = Math.max(cursor, to);
  }
  if (cursor <= last) free.push([cursor, last]);
  return free.filter(([from, to]) => to >= from && from <= last);
}

/** Pull `minutes` onto the 5-minute grid without leaving its span. A span too
 *  narrow to hold a grid mark keeps the exact edge instead. */
function onGrid(minutes: number, [from, to]: [number, number]) {
  for (const candidate of [Math.round(minutes / STEP) * STEP, Math.ceil(minutes / STEP) * STEP, Math.floor(minutes / STEP) * STEP]) {
    if (candidate >= from && candidate <= to) return candidate;
  }
  return Math.min(Math.max(minutes, from), to);
}

/**
 * `raw` when it is a legal start, and otherwise the nearest legal one -- in the
 * direction the bar is travelling, so a drag rightwards into a blocked span
 * comes out the far side of it rather than sticking to the near edge.
 *
 * `raw` is returned unchanged when nothing is free. A day with no legal time
 * for a long run is a real possibility, and a bar that cannot be dragged at all
 * would read as a broken screen; the warning card says what is wrong instead.
 */
export function nearestAllowed(raw: number, ranges: BlockedRange[], direction: 1 | -1 | 0 = 0): number {
  const minutes = Math.min(Math.max(Math.round(raw), 0), DAY - 1);
  if (!blockingRange(minutes, ranges)) return minutes;
  const free = freeSpans(ranges);
  if (!free.length) return raw;
  const holding = free.find(([from, to]) => minutes >= from && minutes <= to);
  if (holding) return minutes;

  const forward = free.find(([from]) => from > minutes);
  const backward = [...free].reverse().find(([, to]) => to < minutes);
  const pick = direction > 0 ? forward ?? backward
    : direction < 0 ? backward ?? forward
    : !forward ? backward
      : !backward ? forward
        : forward[0] - minutes <= minutes - backward[1] ? forward : backward;
  if (!pick) return raw;
  return onGrid(direction > 0 && pick === forward ? pick[0] : direction < 0 && pick === backward ? pick[1]
    : pick === forward ? pick[0] : pick[1], pick);
}

/** The blocked span `minutes` falls in, for the line telling the operator why a
 *  drag would not stop there. */
export function blockingRange(minutes: number, ranges: BlockedRange[]): BlockedRange | undefined {
  return ranges.find((range) => minutes > range.from && minutes < range.to);
}

export type Severity = "danger" | "caution";
export type SafetyWarning = { id: string; severity: Severity; line?: string; text: string };

export type SafetyContext = {
  /** How a bot minute is printed for the operator; the Schedule screen passes
   *  one that moves it onto the display timezone. */
  clock?: (minutes: number) => string;
  capsEnabled?: boolean;
  /** Captions per campaign slug, from the live `campaigns` view. */
  captionCounts?: Record<string, number>;
  limits?: SendSafetyLimits;
};

/** Messages a run puts on one line per minute, spread at its quickest -- the
 *  upper bound on how fast it can drive that number. */
function lineRate(slot: DaySlot, line: string) {
  return sendsOn(slot, line) / Math.max(1, (slot.delivery ? runDurationSeconds(slot) : fastestRunSeconds(slot.targetCount)) / 60);
}

/** Per-minute send rate on one line, from runs spread at their quickest -- the
 *  upper bound on how fast the line could be made to go. */
function rateByMinute(slots: DaySlot[], line: string) {
  const rate = new Array<number>(DAY).fill(0);
  for (const slot of slots) {
    const sends = sendsOn(slot, line);
    if (sends <= 0) continue;
    const spread = Math.max(1, Math.round((slot.delivery ? runDurationSeconds(slot) : fastestRunSeconds(slot.targetCount)) / 60));
    for (let step = 0; step < spread; step += 1) rate[(slot.minutes + step) % DAY] += sends / spread;
  }
  return rate;
}

/** The busiest 60 minutes on a line, and when it starts. */
function peakHour(rate: number[]) {
  let window = 0;
  for (let minute = 0; minute < 60; minute += 1) window += rate[minute];
  let best = window;
  let at = 0;
  for (let minute = 1; minute < DAY; minute += 1) {
    window += rate[(minute + 59) % DAY] - rate[minute - 1];
    if (window > best + 1e-9) { best = window; at = minute; }
  }
  return { sends: best, at };
}

/** The longest stretch a line is busy, bridging quiet gaps shorter than
 *  `quietGapMinutes`, in minutes. */
function longestStretch(slots: DaySlot[], line: string, gap: number) {
  const busy = new Array<boolean>(DAY).fill(false);
  for (const slot of slots) {
    if (sendsOn(slot, line) <= 0) continue;
    const [start, end] = busyWindow(slot);
    for (let minute = Math.floor(start); minute < Math.ceil(end); minute += 1) busy[((minute % DAY) + DAY) % DAY] = true;
  }
  if (busy.every(Boolean)) return DAY;
  // Start from a minute that is quiet, so a stretch spanning midnight is
  // measured once and whole rather than cut in two at the day boundary.
  const origin = busy.indexOf(false);
  if (origin === -1) return DAY;
  let best = 0;
  let current = 0;
  let idle = 0;
  for (let step = 0; step < DAY; step += 1) {
    if (busy[(origin + step) % DAY]) { current += idle + 1; idle = 0; }
    else if (current > 0 && idle < gap) idle += 1;
    else { best = Math.max(best, current); current = 0; idle = 0; }
  }
  return Math.max(best, current);
}

const hours = (minutes: number) => {
  const whole = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return rest ? `${whole} h ${rest} min` : plural(whole, "hour");
};

/**
 * What is wrong with the day that moving a bar cannot put right: a line's
 * volume, its peak rate, a schedule already saved with runs stacked on one
 * line. Ordered worst first, so the card's preview shows the five that matter.
 */
export function sendSafety(slots: DaySlot[], context: SafetyContext = {}): SafetyWarning[] {
  const limits = context.limits ?? SEND_SAFETY_LIMITS;
  const clock = context.clock ?? clockLabel;
  const live = slots.filter(posts);
  const warnings: SafetyWarning[] = [];

  const lines = [...new Set(live.flatMap(linesOf))].sort();
  for (const line of lines) {
    const daily = live.reduce((total, slot) => total + sendsOn(slot, line), 0);
    if (daily > limits.dailyCaution) {
      const danger = daily > limits.dailyDanger;
      warnings.push({ id: `line-daily:${line}`, line, severity: danger ? "danger" : "caution",
        text: `${lineLabel(line, true)} is scheduled to send ${plural(daily, "message")} today, past the ${danger ? limits.dailyDanger : limits.dailyCaution} a day this console treats as safe for one WhatsApp number. Move groups to another line or take some off these campaigns.` });
    }

    const peak = peakHour(rateByMinute(live, line));
    const perHour = Math.round(peak.sends);
    if (perHour > limits.hourlyCaution) {
      const danger = perHour > limits.hourlyDanger;
      warnings.push({ id: `line-hour:${line}`, line, severity: danger ? "danger" : "caution",
        text: `${lineLabel(line, true)} could send about ${plural(perHour, "message")} in the hour from ${clock(peak.at)}, past the ${danger ? limits.hourlyDanger : limits.hourlyCaution} an hour this console treats as safe. Spread those runs further apart.` });
    }

    const stretch = longestStretch(live, line, limits.quietGapMinutes);
    if (stretch > limits.continuousHours * 60 && stretch < DAY) {
      warnings.push({ id: `line-continuous:${line}`, line, severity: "caution",
        text: `${lineLabel(line, true)} is busy for ${hours(stretch)} without a quiet ${plural(limits.quietGapMinutes, "minute")} anywhere in it. A number that never stops sending is the pattern WhatsApp looks for.` });
    } else if (stretch >= DAY) {
      warnings.push({ id: `line-continuous:${line}`, line, severity: "danger",
        text: `${lineLabel(line, true)} never goes quiet: something is sending from it at every hour of the day. A number that never stops sending is the pattern WhatsApp looks for.` });
    }
  }

  for (const slot of live) {
    if (slot.delivery?.insufficientCapacity) warnings.push({ id: `delivery-capacity:${slotKey(slot)}`, severity: "caution",
      text: `${campaignTitle(slot.slug)} has insufficient delivery capacity or deferred targets. Review its delivery window and shared-line workload.` });
  }

  for (const clash of clashes(live)) {
    if (clash.selfCollision) {
      warnings.push({ id: `self-collision:${clash.current.slug}`, severity: "caution",
        text: `${campaignTitle(clash.current.slug)} can still be sending at ${clock(clash.finishes % DAY)}, when its own next run starts at ${clock(clash.next.minutes)}. That run finds the campaign's lock taken and posts nothing at all.` });
      continue;
    }
    if (clash.sends <= limits.trivialSends && clash.nextSends <= limits.trivialSends) continue;
    // Each run sleeps on its own clock, so while both are in flight the line
    // sees the two rates added together -- and because the draws are
    // independent, two sends can land seconds apart whatever the means say.
    // Measured at each run's quickest, the same spread `peakHour` uses.
    const everySeconds = Math.max(1, Math.round(60 / Math.max(1e-6,
      lineRate(clash.current, clash.account) + lineRate(clash.next, clash.account))));
    warnings.push({ id: `line-overlap:${clash.account}:${slotKey(clash.current)}:${slotKey(clash.next)}`, line: clash.account,
      severity: everySeconds < limits.minEffectiveGapSeconds ? "danger" : "caution",
      text: `On ${lineLabel(clash.account)}, ${campaignTitle(clash.current.slug)} (${plural(clash.sends, "message")}) can still be sending at ${clock(clash.finishes % DAY)}, after ${campaignTitle(clash.next.slug)} (${plural(clash.nextSends, "message")}) starts at ${clock(clash.next.minutes)}. Each run paces itself alone, so together they put one message on the line about every ${everySeconds} s, against the 20-60 s the bot paces for.` });
  }

  if (context.capsEnabled === false && live.length > 1) {
    warnings.push({ id: "caps-off", severity: "caution",
      text: `Daily ad caps are off, so nothing limits how many of today's ${plural(live.length, "run")} land in the same group. A group seeing every campaign every day is what gets a line reported.` });
  }

  for (const slot of live) {
    const captions = context.captionCounts?.[slot.slug];
    if (captions === 1 && slot.targetCount >= limits.captionFloor) {
      warnings.push({ id: `one-caption:${slot.slug}`, severity: "caution",
        text: `${campaignTitle(slot.slug)} has one caption for all ${plural(slot.targetCount, "group")}. Per-group tracking links still vary the text, but more than one caption varies it further.` });
    }
  }

  const rank = (warning: SafetyWarning) => warning.severity === "danger" ? 0 : 1;
  return warnings.sort((first, second) => rank(first) - rank(second));
}
