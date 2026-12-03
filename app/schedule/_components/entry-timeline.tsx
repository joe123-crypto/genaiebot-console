"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { activeSlot, allWithheld, postingSlots, nextUp, runEndsAt, runningNow, slotKey } from "@/src/domains/schedule";
import { blockedRanges, freeSpans, lineLabel, nearestAllowed, sendSafety } from "@/src/domains/send-safety";
import type { BlockedRange, SafetyContext } from "@/src/domains/send-safety";
import { groupLine, lineNote, lineReason } from "@/src/domains/line-availability";
import type { LineAvailabilityMap } from "@/src/domains/line-availability";
import type { DaySlot } from "@/src/domains/schedule";
import { campaignTitle, clockLabel, plural, worstCaseRunSeconds } from "@/src/lib/format";
import { botMinutes, displayClock, displayTimelineClock, zoneShiftMinutes } from "@/src/lib/timezone";
import { useDisplayTimezone } from "@/app/_components/timezone-context";
import { Disclosure } from "@/app/_components/disclosure";
import { CardStack } from "@/app/_components/card-stack";
import type { StackCard } from "@/app/_components/card-stack";
import { CalendarCheck, CalendarOff, CheckCircle2, ClipboardPaste, Copy, Pause, Play, Plus, Trash2, X } from "lucide-react";
import { notifyLiveChange } from "@/app/_components/use-live";
import { saveScheduleAction, saveScheduleEntriesAction } from "@/app/schedule/actions";
import type { ScheduleEntriesRequest, ScheduleEntryChange } from "@/src/lib/types";

import { AddCampaignDialog } from "./add-campaign-dialog";
import type { CampaignRow } from "@/src/lib/live-types";
import { WEEKDAYS } from "@/src/domains/campaign-days";

const POP_WIDTH = 270;
/** Rough popover height, only used to decide whether it opens below or above its bar. */
const POP_ESTIMATE = 180;
const WARNING_PREVIEW_COUNT = 5;
/** The card's `schedule-overlap*` class names predate it widening from overlaps
 *  alone to everything that puts a line at risk; they are left as they are so
 *  the stylesheet and the height measurement below keep one name between
 *  them. */

/** A card for the summary's warning stack. `count` is how many warnings it
 *  holds, for the compact label; one when left out. */
export type SummaryWarning = StackCard & { count?: number };

type Draft = { date: string; base: Map<string, string | null>; slots: DaySlot[] };
const ordered = (slots: DaySlot[]) => [...slots].sort((first, second) => slotKey(first).localeCompare(slotKey(second)));
const desired = (slot: DaySlot) => [slot.minutes, Boolean(slot.paused), Boolean(slot.skipped), Boolean(slot.deleted)];
/** What a saved run looked like when the draft first touched it: its desired state and the
 *  revision its campaign was serving. `null` records a run the draft created, which has to stay
 *  absent server-side. Kept per run because the bot's precondition is per change, not per day --
 *  a digest of the whole day would let an unrelated campaign's revision bump kill the draft. */
const baseline = (slot: DaySlot | undefined) => slot ? JSON.stringify([desired(slot), slot.scheduleEdit?.revision]) : null;
const snap = (minutes: number) => Math.min(1435, Math.max(0, Math.round(minutes / 5) * 5));
const label = (slot: DaySlot) => campaignTitle(slot.slug);

/** Why a run that has lost every group to its lines posts nothing: "line
 *  disconnected" for one line, the general case for several. */
function withheldNote(slot: DaySlot, lines: LineAvailabilityMap | undefined) {
  const ids = slot.withheld?.lines ?? [];
  return (ids.length === 1 ? lineNote(groupLine(lines, ids[0])) : null) ?? "lines not connected";
}

/** Entry bots report the last confirmed run as `confirmed`; older ones only as
 * scheduleEdit.confirmedMinutes. Reading one and not the other hides a pending run. */
function confirmedNote(slot: DaySlot, shift: number) {
  if (slot.confirmed) return `Last confirmed: ${displayClock(slot.confirmed.minutes, shift)}${slot.confirmed.paused ? ", paused"
    : slot.confirmed.skipped ? ", skipped" : slot.confirmed.deleted ? ", deleted" : ""}.`;
  const minutes = slot.scheduleEdit?.confirmedMinutes;
  return typeof minutes === "number" ? `Last confirmed: ${displayClock(minutes, shift)}.` : "No confirmed run on this day.";
}

/** A slot the bot will not let us move, including one that arrived without an edit contract:
 * sending an empty expectedRevision only earns a misleading "Invalid schedule change." */
const editable = (slot: DaySlot) => Boolean(slot.scheduleEdit) && slot.scheduleEdit!.editable !== false;

/** `summary` and `warnings` are passed in rather than read here: the counts and
 * the other warning cards poll their own sources, and this component stays free
 * of live fetching. `warnings` comes most urgent first; the overlaps join last. */
export function EntryTimeline({ slots: serverSlots, nowMinutes, timezone, date, saveUnavailableReason, entriesUnavailableReason, addUnavailableReason, summary, safetyContext, warnings = [], onEditingChange, lines }: {
  slots: DaySlot[]; nowMinutes: number; timezone: string; date: string;
  /** Each line's live state. Groups on a disconnected line are taken out of
   *  every run's length here, at render time, rather than out of `slots`: the
   *  draft and the post-save hold both key on the slots as the server sent
   *  them, and a line changing state is not an edit. */
  lines?: LineAvailabilityMap;
  saveUnavailableReason?: string; entriesUnavailableReason?: string; addUnavailableReason?: string; summary?: ReactNode; warnings?: SummaryWarning[];
  safetyContext?: SafetyContext;
  /** Lets the page hold the live poll still while there are unsaved changes. Read through
   *  a ref, so it need not be a stable reference. */
  onEditingChange?: (editing: boolean) => void;
}) {
  /** The campaign day is the bot's, and so is every minute in `slots`, in what
   *  is saved, and in the overlap maths. Only the labels move: `shown` is the
   *  one place a bot minute becomes something an operator reads, and
   *  `botMinutes` is the one place a time they typed comes back. */
  const displayZone = useDisplayTimezone();
  const shift = zoneShiftMinutes(timezone, displayZone);
  const shown = (slot: { minutes: number }) => displayClock(slot.minutes, shift);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const [accepted, setAccepted] = useState<{ base: string; slots: DaySlot[] } | null>(null);
  const [selection, setSelection] = useState<{ key: string; trigger?: HTMLElement } | null>(null);
  const selected = selection?.key;
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [pasteTime, setPasteTime] = useState("12:00");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [uncertain, setUncertain] = useState<ScheduleEntriesRequest | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const saving = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const timelineCard = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const warningCard = useRef<HTMLDivElement>(null);
  const barRefs = useRef(new Map<string, HTMLSpanElement>());
  const drag = useRef<{ key: string; startX: number; minutes: number; width: number; moved: boolean; previous: Draft | null } | null>(null);
  const suppressClick = useRef(false);
  const snapshot = JSON.stringify([date, ordered(serverSlots)]);
  const slots = accepted?.base === snapshot ? accepted.slots : serverSlots;
  const saved = new Map(slots.map((slot) => [slotKey(slot), slot]));
  const view = draft?.slots ?? slots;
  const changes = view.filter((slot) => JSON.stringify(desired(slot)) !== JSON.stringify(saved.has(slotKey(slot)) ? desired(saved.get(slotKey(slot))!) : null));
  const dirty = changes.length > 0;
  const stale = draft !== null && (draft.date !== date || movedUnderDraft(draft.base));
  const locked = pending || uncertain !== null || Boolean(saveUnavailableReason);
  /** Bots without entry support still move times, so this gates the entry actions alone. */
  const entriesEnabled = !entriesUnavailableReason;
  /** The view as it will actually run: what is drawn, timed and checked for overlaps. */
  const todayView = view.filter(slot => slot.occursOnDate !== false);
  const offDayEntries = view.filter(slot => slot.occursOnDate === false && !slot.deleted);
  const posted = postingSlots(todayView, lines);
  const selectedSlot = posted.find((slot) => slotKey(slot) === selected);
  const groups = new Map<string, DaySlot[]>();
  for (const slot of ordered(posted)) groups.set(slot.slug, [...(groups.get(slot.slug) ?? []), slot]);
  const activeView = postingSlots(dirty ? todayView : todayView.flatMap((slot) => {
    if (slot.scheduleEdit?.status !== "pending") return [slot];
    if (slot.confirmed) return [{ ...slot, ...slot.confirmed, time: clockLabel(slot.confirmed.minutes) }];
    const minutes = slot.scheduleEdit.confirmedMinutes;
    return typeof minutes === "number" ? [{ ...slot, minutes, time: clockLabel(minutes) }] : [];
  }), lines);
  const running = runningNow(activeView, nowMinutes);
  /** Keyed by the minute the run was judged at, not just the slot: a pending move is judged at
   * its confirmed time while its bar is drawn at the unconfirmed one, and highlighting that bar
   * would call a run active before it starts. */
  const runningAt = new Map(running.map((slot) => [slotKey(slot), slot.minutes]));
  const upcoming = nextUp(activeView, nowMinutes);
  /** What is wrong with the day that moving a bar cannot put right. Computed
   *  per render rather than memoised: a drag changes `view` every frame, so a
   *  memo keyed on it would recompute anyway, and a dozen slots across two
   *  lines is not work worth caching. */
  const found = sendSafety(dirty ? posted : activeView, { ...safetyContext, clock: (minutes) => displayTimelineClock(minutes, shift) });
  const warningRows = found.map((warning) => <div key={warning.id} className={warning.severity === "danger" ? "schedule-risk" : undefined}>{warning.text}</div>);
  const moreRows = warningRows.slice(WARNING_PREVIEW_COUNT);

  /** Start times a run may not take, because taking one would put it in flight
   *  beside another run that shares a WhatsApp line with it. Runs on lines it
   *  does not touch produce nothing here, which is the point: they can sit at
   *  the same minute quite safely.
   *
   *  Asked per slot rather than read off `dragging`: the first pointer move
   *  both starts the drag and applies a time, and `dragging` is still null in
   *  that pass -- taking the ranges from it would let the first frame of every
   *  drag through unguarded. */
  const rangesFor = (slot: DaySlot) => blockedRanges(posted.find((row) => slotKey(row) === slotKey(slot)) ?? slot, posted);
  /** The run the bands and the held-back line are drawn for: the one under the
   *  pointer, or the one whose options are open and whose arrow keys move it. */
  const guarded = posted.find((slot) => slotKey(slot) === (dragging ?? selected));
  const guardRanges = guarded ? rangesFor(guarded) : [];
  const copySource = copied ? posted.find((slot) => slot.slug === copied && !slot.deleted) : undefined;
  const copyRanges = copySource ? blockedRanges(copySource, posted) : [];
  /** The run a dragged bar is currently butting up against -- it was let go
   *  inside that span and came out at this edge. Said under the timeline so the
   *  jump reads as a rule rather than as the screen misbehaving. */
  const heldBy = dragging && guarded
    ? guardRanges.find((range) => Math.abs(guarded.minutes - range.from) < 5 || Math.abs(guarded.minutes - range.to) < 5)
    : undefined;
  const guardedNowhere = guarded !== undefined && guardRanges.length > 0 && freeSpans(guardRanges).length === 0;
  const hasMoreWarnings = moreRows.length > 0;
  const overlapCard = (pager: ReactNode) => <div className={`banner schedule-overlap${found.some((warning) => warning.severity === "danger") ? " banner-warning" : ""}`} ref={warningCard}>
    <div role="status"><div className="card-stack-head"><strong>{found.some((warning) => warning.severity === "danger") ? "This schedule puts a WhatsApp line at risk." : "Worth checking before this day sends."}</strong>{pager}</div>
      {warningRows.slice(0, WARNING_PREVIEW_COUNT)}
    </div>
    {hasMoreWarnings && <details className="schedule-overlap-disclosure" onKeyDown={(event) => {
      const disclosure = event.currentTarget;
      if (event.key !== "Escape" || !disclosure.open) return;
      event.stopPropagation();
      disclosure.open = false;
      disclosure.querySelector("summary")?.focus();
    }}>
      <summary><span>Show {moreRows.length} more</span><span>Show fewer</span></summary>
      <div className="schedule-overlap-extra" role="region" aria-label="Additional warnings" tabIndex={0}>
        {moreRows}
      </div>
    </details>}
  </div>;
  const cards: SummaryWarning[] = found.length
    ? [...warnings, { key: "overlaps", name: plural(found.length, "send-safety warning"), count: found.length, render: overlapCard }]
    : warnings;
  const warningCount = cards.reduce((total, card) => total + (card.count ?? 1), 0);
  const nowOffset = `${nowMinutes / 1440 * 100}%`;

  /** A poll that lands mid-draft replaces `serverSlots`, so the page holds it still while
   *  there are unsaved changes to protect. Keyed on `dirty`, not on `draft`: an edit that
   *  cancels itself out leaves a draft behind with nothing in it, and pausing for that would
   *  stop updates while the screen says the schedule is saved.
   *
   *  Never held while `uncertain`. There the draft is already pinned and every control is
   *  locked, so a poll can disturb nothing -- and holding would deadlock: `dirty` is measured
   *  against `serverSlots`, which only a poll can refresh, so a lost reply would freeze the
   *  page with no way back, Reset included (it is barred by `locked`). */
  const holdPoll = dirty && uncertain === null;
  /** Through a ref so the effects do not depend on the callback's identity: an inline arrow
   *  from a caller would otherwise flip this false/true on every render, without end. */
  const editingSignal = useRef(onEditingChange);
  editingSignal.current = onEditingChange;
  useEffect(() => { editingSignal.current?.(holdPoll); }, [holdPoll]);
  useEffect(() => () => editingSignal.current?.(false), []);

  useEffect(() => {
    const warning = warningCard.current;
    const timeline = timelineCard.current;
    if (!hasMoreWarnings || !warning || !timeline) return;

    const measure = () => {
      const remaining = timeline.getBoundingClientRect().bottom - warning.getBoundingClientRect().bottom;
      warning.style.setProperty("--overlap-available-height", `${Math.max(0, remaining)}px`);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(warning);
    observer?.observe(timeline);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      warning.style.removeProperty("--overlap-available-height");
    };
  }, [hasMoreWarnings]);

  useEffect(() => { if (selection) panel.current?.focus({ preventScroll: true }); }, [selection]);

  /** The fixed panel can follow its trigger without being clipped by the scroll area. */
  useEffect(() => {
    if (!selection) { setAnchor(null); return; }
    const scrollArea = scroller.current;
    const trigger = selection.trigger ?? barRefs.current.get(selection.key);
    const options = panel.current;
    if (!scrollArea || !trigger || !options) return;

    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const width = options.offsetWidth || POP_WIDTH;
      const height = options.offsetHeight || POP_ESTIMATE;
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const below = rect.bottom + 8;
      const preferredTop = below + height + 12 <= window.innerHeight ? below : rect.top - height - 8;
      const top = Math.max(12, Math.min(preferredTop, window.innerHeight - height - 12));
      setAnchor({ left, top });
    };
    const followScroll = () => {
      const viewport = scrollArea.getBoundingClientRect();
      const rect = trigger.getBoundingClientRect();
      const top = Math.max(viewport.top, ruler.current?.getBoundingClientRect().bottom ?? viewport.top);
      if (rect.bottom <= top || rect.top >= viewport.bottom || rect.right <= viewport.left || rect.left >= viewport.right) {
        if (options.contains(document.activeElement)) scrollArea.focus({ preventScroll: true });
        setSelection(null);
        setConfirmDelete(false);
        return;
      }
      place();
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(options);
    observer?.observe(scrollArea);
    scrollArea.addEventListener("scroll", followScroll);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      scrollArea.removeEventListener("scroll", followScroll);
      window.removeEventListener("resize", place);
    };
  }, [selection, selectedSlot?.minutes]);

  /** Has the server moved any run this draft recorded a baseline for? */
  function movedUnderDraft(base: Map<string, string | null>) {
    for (const [key, recorded] of base) if (baseline(saved.get(key)) !== recorded) return true;
    return false;
  }
  /** Records a run's baseline the first time the draft touches it, and never again: re-recording
   *  would quietly adopt a change that landed underneath the draft instead of flagging it. */
  function touch(previous: Draft | null, slot: DaySlot) {
    const base = new Map(previous?.base);
    if (!base.has(slotKey(slot))) base.set(slotKey(slot), baseline(saved.get(slotKey(slot))));
    return base;
  }
  function edit(slot: DaySlot, values: Partial<DaySlot>) {
    if (saving.current || locked || !editable(slot)) return;
    setFeedback(null);
    setDraft((previous) => ({ date, base: touch(previous, slot),
      slots: (previous?.slots ?? slots).map((row) => slotKey(row) === slotKey(slot) ? { ...row, ...values } : row) }));
  }
  function move(slot: DaySlot, minutes: number) { edit(slot, { minutes, time: clockLabel(minutes) }); }
  /** Every way a start time gets picked goes through here, so the drag, the
   *  arrow keys and the two paste routes cannot disagree about what is legal.
   *  `from` is where the run is coming from, which decides which side of a
   *  forbidden span it comes out of. */
  function allowed(minutes: number, ranges: BlockedRange[], from?: number) {
    return nearestAllowed(minutes, ranges, from === undefined ? 0 : Math.sign(minutes - from) as 1 | -1 | 0);
  }
  function closeOptions() {
    if (selection) (selection.trigger ?? barRefs.current.get(selection.key))?.focus({ preventScroll: true });
    setSelection(null);
    setConfirmDelete(false);
  }
  function reset() {
    if (saving.current || locked) return;
    drag.current = null;
    setDragging(null);
    setDraft(null);
    setFeedback(null);
    closeOptions();
  }
  function openOptions(slot: DaySlot, trigger: HTMLElement) {
    if (suppressClick.current) { suppressClick.current = false; return; }
    setSelection({ key: slotKey(slot), trigger });
    setPasteTime(displayClock(Math.min(1439, Math.ceil(runEndsAt(slot) / 5) * 5), shift));
    setConfirmDelete(false);
  }
  function addCampaign(campaign: CampaignRow, time: string, weekdays: number[]): string | undefined {
    if (locked || stale || saving.current || !entriesEnabled || addUnavailableReason) return "The timeline is not available for additions. Close this dialog and reload.";
    const existing = view.find(slot => slot.slug === campaign.slug);
    const revision = existing?.scheduleEdit?.revision ?? campaign.scheduleEdit?.revision;
    if (!revision || !/^[a-f0-9]{64}$/.test(revision)) return "This campaign has no usable schedule revision. Refresh the campaign list and try again.";
    const minutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    const occursOnDate = weekdays.includes((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7);
    const entry: DaySlot = { slug: campaign.slug, name: campaign.name, entryId: crypto.randomUUID(), minutes, time,
      targetCount: campaign.targetCount, accounts: campaign.accounts, campaignEnabled: campaign.storeEnabled ?? campaign.enabled,
      paused: false, skipped: false, deleted: false, confirmed: null, occursOnDate,
      recurrence: { timezone, weekdays }, scheduleEdit: { revision, editable: true, status: "pending", confirmedMinutes: null } };
    if (occursOnDate) {
      const candidate = postingSlots([entry], lines)[0];
      if (blockedRanges(candidate, posted).some(range => minutes > range.from && minutes < range.to)) {
        return "This time overlaps another run on a shared WhatsApp line. Choose another time or move that run first.";
      }
    }
    setDraft(previous => ({ date, base: touch(previous, entry), slots: [...(previous?.slots ?? slots), entry] }));
    setFeedback(null);
    return undefined;
  }
  function paste(minutes: number) {
    if (!copied || locked || saving.current || stale) return;
    const source = view.find((slot) => slot.slug === copied && !slot.deleted);
    if (!source || !editable(source)) return;
    const entry: DaySlot = { ...source, entryId: crypto.randomUUID(), minutes, time: clockLabel(minutes), paused: false, skipped: false, deleted: false,
      confirmed: null, occursOnDate: true, recurrence: { timezone, weekdays: [0, 1, 2, 3, 4, 5, 6] } };
    setDraft((previous) => ({ date, base: touch(previous, entry), slots: [...(previous?.slots ?? slots), entry] }));
    setSelection({ key: slotKey(entry) });
    setConfirmDelete(false);
    setFeedback(null);
  }
  function remove(slot: DaySlot) {
    if (!saved.has(slotKey(slot))) {
      setDraft((previous) => {
        if (!previous) return null;
        const base = new Map(previous.base);
        base.delete(slotKey(slot));
        const slots = previous.slots.filter((row) => slotKey(row) !== slotKey(slot));
        // Nothing left that this draft touched, so leave no draft behind: an empty one
        // keeps Reset on screen and would read as unsaved work that does not exist.
        return base.size ? { ...previous, base, slots } : null;
      });
      closeOptions();
    } else edit(slot, { deleted: true });
    setConfirmDelete(false);
  }
  /** Times-only drafts go to the older per-campaign action, which the bot supports without
   * entry support and which recovers its own lost replies server-side. */
  async function saveTimes() {
    saving.current = true;
    setPending(true);
    setFeedback(null);
    try {
      const outcome = await saveScheduleAction({ date, timezone,
        changes: changes.map((slot) => ({ slug: slot.slug, time: slot.time, expectedRevision: slot.scheduleEdit?.revision ?? "" })) });
      if (!outcome.ok) { setFeedback({ error: true, text: outcome.detail }); return; }
      const updated = new Map(outcome.campaigns.map((row) => [row.slug, row]));
      setAccepted({ base: snapshot, slots: view.map((slot) => {
        const row = updated.get(slot.slug);
        return row ? { ...slot, minutes: row.minutes, time: clockLabel(row.minutes), scheduleEdit: row.scheduleEdit } : slot;
      }) });
      setDraft(null);
      closeOptions();
      setFeedback({ error: false, text: outcome.campaigns.some((row) => row.scheduleEdit.status === "pending")
        ? "Times saved. Scheduler updates are pending; the bot will retry automatically." : "Times saved and confirmed by the scheduler." });
      notifyLiveChange();
    } catch {
      setFeedback({ error: true, text: "Could not confirm the save. Changes may have been saved; retry to check the latest times. Your draft is still here." });
    } finally { saving.current = false; setPending(false); }
  }
  async function save() {
    if (saving.current || (!uncertain && (!dirty || stale)) || saveUnavailableReason || !date) return;
    if (!entriesEnabled) return saveTimes();
    const request: ScheduleEntriesRequest = uncertain ?? { operationId: crypto.randomUUID(), date, timezone,
      changes: changes.map((slot): ScheduleEntryChange => ({ slug: slot.slug, entryId: slot.entryId ?? "primary",
        expectedRevision: slot.scheduleEdit?.revision ?? "", create: !saved.has(slotKey(slot)), time: slot.time,
        paused: Boolean(slot.paused), skipped: Boolean(slot.skipped), deleted: Boolean(slot.deleted),
        ...(!saved.has(slotKey(slot)) && slot.recurrence && (slot.recurrence.weekdays.length < 7 || !addUnavailableReason) ? { weekdays: slot.recurrence.weekdays } : {}) })) };
    saving.current = true;
    setPending(true);
    setFeedback(null);
    try {
      const outcome = await saveScheduleEntriesAction(request);
      if (!outcome.ok) {
        setUncertain(outcome.uncertain ? request : null);
        setFeedback({ error: true, text: outcome.detail });
        return;
      }
      const updated = new Map(outcome.entries.map((entry) => [slotKey(entry), entry]));
      const revisions = new Map(outcome.entries.map((entry) => [entry.slug, entry.scheduleEdit!.revision]));
      const merged = view.map((slot) => {
        const entry = updated.get(slotKey(slot));
        return entry ? { ...slot, ...entry } : revisions.has(slot.slug) && slot.scheduleEdit
          ? { ...slot, scheduleEdit: { ...slot.scheduleEdit, revision: revisions.get(slot.slug)! } } : slot;
      });
      setAccepted({ base: snapshot, slots: merged.filter((slot) => !slot.deleted || slot.scheduleEdit?.status === "pending") });
      setUncertain(null);
      setDraft(null);
      closeOptions();
      setFeedback({ error: false, text: outcome.entries.some((entry) => entry.scheduleEdit?.status === "pending")
        ? "Changes saved. Scheduler updates are pending; the bot will retry automatically." : "Changes saved and confirmed by the scheduler." });
      notifyLiveChange();
    } catch {
      setUncertain(request);
      setFeedback({ error: true, text: "Changes may have been saved; your draft is still here. Retry the original request to check its receipt." });
    } finally { saving.current = false; setPending(false); }
  }
  function pointerDown(event: PointerEvent<HTMLSpanElement>, slot: DaySlot) {
    suppressClick.current = false;
    if (locked || slot.deleted || !editable(slot) || event.button !== 0) return;
    const width = event.currentTarget.closest(".timeline-track")?.getBoundingClientRect().width ?? 0;
    if (!width) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { key: slotKey(slot), startX: event.clientX, minutes: slot.minutes, width, moved: false, previous: draft };
  }
  function pointerMove(event: PointerEvent<HTMLSpanElement>, slot: DaySlot) {
    const state = drag.current;
    if (!state || state.key !== slotKey(slot)) return;
    if (!state.moved && Math.abs(event.clientX - state.startX) < 4) return;
    state.moved = true;
    setDragging(state.key);
    // Measured against where the drag STARTED, not where the bar is now: once
    // it has jumped the far side of a span, a frame that reads slightly short
    // of it must not count as travelling backwards and throw it back.
    move(slot, allowed(snap(state.minutes + (event.clientX - state.startX) / state.width * 1440), rangesFor(slot), state.minutes));
  }
  function pointerUp(event: PointerEvent<HTMLSpanElement>, cancelled = false) {
    if (!drag.current) return;
    suppressClick.current = drag.current.moved || cancelled;
    if (cancelled) setDraft(drag.current.previous);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    drag.current = null;
    setDragging(null);
  }
  function keyDown(event: KeyboardEvent<HTMLSpanElement>, slot: DaySlot) {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); suppressClick.current = false; openOptions(slot, event.currentTarget); return; }
    if (event.key === "Escape") { closeOptions(); return; }
    if (slot.deleted) return;
    const step = event.shiftKey ? 1 : 5;
    const values: Record<string, number> = { ArrowLeft: slot.minutes - step, ArrowDown: slot.minutes - step,
      ArrowRight: slot.minutes + step, ArrowUp: slot.minutes + step, PageDown: slot.minutes - 60, PageUp: slot.minutes + 60, Home: 0, End: 1435 };
    if (values[event.key] !== undefined) {
      event.preventDefault();
      move(slot, allowed(Math.max(0, Math.min(1439, values[event.key])), rangesFor(slot), slot.minutes));
    }
  }

  return <>
    <Disclosure className="home-summary" label={`Summary · ${plural(warningCount, "warning")}`}>
      <div className="schedule-summary">
        {cards.length > 0
          ? <CardStack label="Warnings" cards={cards} />
          : <div className="banner banner-ok" role="status"><CheckCircle2 size={17} aria-hidden style={{ flex: "0 0 auto", marginTop: 1 }} />
              <span><strong>The lines look safe.</strong> No line is scheduled past the volume or rate this console treats as safe, and no two runs share one.</span></div>}
        {summary}
      </div>
    </Disclosure>
    {adding && <AddCampaignDialog timezone={timezone} close={() => setAdding(false)} add={addCampaign} />}
    <section className="card day-timeline" ref={timelineCard} aria-labelledby="day-timeline-title">
      <div className="card-head"><h2 className="card-title" id="day-timeline-title">Day timeline</h2>
        <div className="timeline-actions">{draft && <button type="button" className="btn" onClick={reset} disabled={locked}>Reset</button>}
          <button type="button" className="btn btn-primary" title={saveUnavailableReason} disabled={pending || Boolean(saveUnavailableReason) || !date || (!uncertain && (!dirty || stale))} onClick={save}>
            {pending ? "Saving…" : uncertain ? "Retry original request" : "Save changes"}</button>
          <button type="button" className="btn" aria-label="Add campaign" title={addUnavailableReason ?? entriesUnavailableReason ?? "Add campaign"}
            disabled={locked || stale || !entriesEnabled || Boolean(addUnavailableReason)} onClick={event => { closeOptions(); event.currentTarget.focus(); setAdding(true); }}><Plus size={17} aria-hidden /></button></div>
      </div>
      <div className="timeline-feedback" tabIndex={0} role="group" aria-label="Schedule feedback">
        {saveUnavailableReason && <p className="card-note">{saveUnavailableReason}</p>}
        {!saveUnavailableReason && entriesUnavailableReason && <p className="card-note">{entriesUnavailableReason}</p>}
        {!saveUnavailableReason && !entriesUnavailableReason && addUnavailableReason && <p className="card-note">{addUnavailableReason}</p>}
        {feedback && <p className={feedback.error ? "caption-error" : "card-note"} role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
        {stale && !uncertain && <p className="caption-error" role="alert">The schedule changed while you were editing. Reset to load the latest times.</p>}
        {heldBy && <p className="card-note" role="status">Kept clear of {label(heldBy.because)}, which is on {lineLabel(heldBy.line)} until {displayTimelineClock(runEndsAt(heldBy.because), shift)}. Two runs sharing a line double its send rate.</p>}
        {guardedNowhere && guarded && <p className="caption-error" role="alert">There is no time of day {label(guarded)} can run without overlapping another campaign on a line they share. Move it to a line of its own, or take groups off the campaigns it collides with.</p>}
        {holdPoll && <p className="card-note" role="status">Live updates are paused while you have unsaved changes.</p>}
        <p className="card-note" role="status">{dirty ? "Unsaved changes. The bot still runs the saved schedule until you save." : "Saved schedule. Pending updates retain their last-confirmed times."}</p>
      </div>
      {offDayEntries.length > 0 && <div className="timeline-feedback" role="region" tabIndex={0} aria-label="Schedules outside this day">
        <strong>{dirty ? "Pending additions outside this day" : "Saved schedules outside this day"}</strong>
        {offDayEntries.map(slot => <div key={slotKey(slot)}>{label(slot)} · {slot.time} · {slot.recurrence?.weekdays.map(day => WEEKDAYS[day]).join(", ")} · {timezone}
          {slot.campaignEnabled === false && " · Campaign off"}
          {!saved.has(slotKey(slot)) && <button type="button" className="btn" disabled={locked} onClick={() => remove(slot)}>Remove addition</button>}
        </div>)}
      </div>}
      <div className="card-pad timeline-body">
        <div className="timeline-scroll" role="region" aria-label="Campaign timeline" tabIndex={0} ref={scroller}>
          <div className="timeline-context">
            <p className="card-note timeline-guide">Click a bar for options. Drag along its row to change the start time. Length shows the worst-case estimate. Purple uses the ads line and blue uses the default line.</p>
            <div className="timeline-status" role="status"><span className={`run-dot${running.length && !dirty ? " is-live" : ""}`} aria-hidden />
              <span className="cell-mono">{displayClock(nowMinutes, shift)} in {displayZone}</span>
              {shift !== 0 && <span className="card-note">Campaign day planned in {timezone}.</span>}
              <span>{dirty ? "If saved: " : ""}{running.length ? `${[...new Set(running.map(label))].join(" and ")} could still be sending.`
                : upcoming ? `Nothing sending. ${label(upcoming)} is next at ${shown(upcoming)}.` : "Nothing sending. The day's runs are over."}</span></div>
            {copied && <p className="card-note" role="status">Copied {campaignTitle(copied)}. Click an empty time on its row or use Paste below. Added runs recur every day until deleted.</p>}
          </div>
          <div className="timeline-canvas">
          <div className="timeline-row timeline-header" ref={ruler}><strong className="cell-mono">Time · {displayZone}</strong><div className="timeline-axis timeline-ruler cell-mono">
            {Array.from({ length: 13 }, (_, index) => index * 2).map((hour) => <span key={hour} style={{ left: `${hour / 24 * 100}%` }}>{displayClock(hour * 60, shift)}</span>)}
            <span className="timeline-now-label" style={{ left: nowOffset }}>{displayClock(nowMinutes, shift)} now</span></div></div>
          {[...groups].map(([slug, campaignSlots]) => <div className="timeline-row" key={slug} data-campaign={slug}>
            <div className="timeline-entry-cell">
              {(() => {
                const first = campaignSlots[0], held = first.withheld;
                const total = plural(first.targetCount + (held?.groups ?? 0), "group");
                const why = held?.lines.map((id) => lineReason(id, groupLine(lines, id))).filter(Boolean).join(" ");
                return <span className="timeline-entry-name" title={`${label(first)} · ${total}${held ? ` · ${held.groups} not posting. ${why}` : ""}`}>
                  <span className="cell-strong">{label(first)}</span> <span className="card-note">· {total}{held && !allWithheld(first) && ` · ${held.groups} not posting`}</span></span>;
              })()}
              {campaignSlots.map((slot, index) => {
                const base = saved.get(slotKey(slot)), moved = base && base.minutes !== slot.minutes;
                return <div className="timeline-entry-label" key={slotKey(slot)}>
                  <button type="button" className="timeline-label-button" aria-haspopup="dialog" onClick={(event) => { suppressClick.current = false; openOptions(slot, event.currentTarget); }} aria-label={`${label(slot)} run ${index + 1} options`}>
                    {campaignSlots.length > 1 && `${index + 1}. `}{moved && <><span className="timeline-was">{shown(base)}</span> → </>}<strong>{shown(slot)}</strong></button>
                  {" "}{allWithheld(slot)
                    ? <span className="timeline-range" title={`Not posting: ${withheldNote(slot, lines)}`}>· {withheldNote(slot, lines)}</span>
                    : <span className="timeline-range">→ {displayTimelineClock(runEndsAt(slot), shift)} · {Math.round(worstCaseRunSeconds(slot.targetCount) / 60)}m</span>}
                  {slot.deleted ? <span className="card-note"> · Removal {dirty ? "drafted" : "pending"}</span> : slot.paused ? <span className="card-note"> · Paused</span> : slot.skipped ? <span className="card-note"> · Skipped {date}</span> : null}
                  {slot.campaignEnabled === false && <span className="card-note"> · Campaign off</span>}
                  {slot.scheduleEdit?.status === "pending" && <div className="card-note">Scheduler pending. {confirmedNote(slot, shift)}</div>}
                  {slot.scheduleEdit?.editable === false && <div className="card-note">{slot.scheduleEdit.reason}</div>}
                </div>;
              })}
            </div>
            <div className="timeline-track" onClick={(event) => {
              if (event.target !== event.currentTarget || copied !== slug || suppressClick.current) { suppressClick.current = false; return; }
              const bounds = event.currentTarget.getBoundingClientRect();
              if (bounds.width) paste(allowed(snap((event.clientX - bounds.left) / bounds.width * 1440), copyRanges));
            }}>
              {(dragging || selected) && guarded?.slug === slug && guardRanges.map((range, index) =>
                <span className="timeline-blocked" key={`${range.line}-${range.from}-${index}`} aria-hidden
                  title={`${label(range.because)} is on ${lineLabel(range.line)} then`}
                  style={{ left: `${range.from / 1440 * 100}%`, width: `${(range.to - range.from) / 1440 * 100}%` }} />)}
              {campaignSlots.map((slot, index) => {
                // A run with every group on a disconnected line sends nothing, so nothing is drawn.
                if (allWithheld(slot)) return null;
                const key = slotKey(slot), base = saved.get(key), moved = base && base.minutes !== slot.minutes;
                const minutes = worstCaseRunSeconds(slot.targetCount) / 60, endsAt = displayTimelineClock(runEndsAt(slot), shift);
                return <span key={key}>
                  {moved && <span className="timeline-ghost" style={{ left: `${base.minutes / 1440 * 100}%` }} title={`saved time ${shown(base)}`} aria-hidden />}
                  <span ref={(element) => { if (element) barRefs.current.set(key, element); else barRefs.current.delete(key); }}
                    className={`timeline-fill is-draggable${(slot.accounts.ads ?? 0) > (slot.accounts.default ?? 0) ? " is-ads" : ""}${runningAt.get(key) === slot.minutes && activeSlot(slot) ? " is-running" : ""}${runEndsAt(slot) <= nowMinutes ? " is-done" : ""}${!activeSlot(slot) ? " is-inactive" : ""}${moved ? " is-moved" : ""}${dragging === key ? " is-dragging" : ""}${selected === key ? " is-selected" : ""}`}
                    role="slider" tabIndex={0} aria-disabled={locked || slot.deleted || !editable(slot)}
                    aria-label={`${label(slot)} run ${index + 1} start time`} aria-valuemin={0} aria-valuemax={1439} aria-valuenow={slot.minutes}
                    aria-valuetext={`${shown(slot)}, to ${endsAt} at worst`} aria-haspopup="dialog" aria-controls={selected === key ? "timeline-options" : undefined}
                    title={`${shown(slot)} to ${endsAt} at worst — click for options or drag to change`}
                    onClick={(event) => { event.stopPropagation(); openOptions(slot, event.currentTarget); }} onPointerDown={(event) => pointerDown(event, slot)}
                    onPointerMove={(event) => pointerMove(event, slot)} onPointerUp={(event) => pointerUp(event)} onPointerCancel={(event) => pointerUp(event, true)}
                    onKeyDown={(event) => keyDown(event, slot)}
                    style={{ left: `${slot.minutes / 1440 * 100}%`, right: "auto", width: `${Math.min(minutes, 1440 - slot.minutes) / 1440 * 100}%`, minWidth: 0 }}>
                    <span className="timeline-duration">{shown(slot)} – {endsAt} · {Math.round(minutes)}m at worst</span></span>
                </span>;
              })}<span className="timeline-now" style={{ left: nowOffset }} aria-hidden />
            </div>
          </div>)}
        </div></div>
        {selectedSlot && <div className="timeline-pop" id="timeline-options" role="dialog" aria-modal="false" aria-labelledby="timeline-options-title" tabIndex={-1} ref={panel}
          style={{ top: anchor?.top ?? 0, left: anchor?.left ?? 0, width: POP_WIDTH }}
          onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); closeOptions(); } }}>
          <div className="timeline-pop-head"><h3 id="timeline-options-title">{label(selectedSlot)}</h3>
            <button type="button" className="icon-btn" aria-label="Close options" title="Close options" onClick={closeOptions}><X size={15} aria-hidden /></button></div>
          <p className="timeline-pop-meta">{shown(selectedSlot)} – {displayTimelineClock(runEndsAt(selectedSlot), shift)} · {Math.round(worstCaseRunSeconds(selectedSlot.targetCount) / 60)}m at worst
            {selectedSlot.recurrence && <> · {selectedSlot.recurrence.weekdays.length === 7 ? "every day" : selectedSlot.recurrence.weekdays.map((day) => ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][day]).join(", ")}</>}</p>
          <label className="timeline-time-input">Start <input aria-label="Start time" type="time" value={shown(selectedSlot)} disabled={locked || selectedSlot.deleted || !editable(selectedSlot)}
            onChange={(event) => { if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(event.target.value)) { const [hour, minute] = event.target.value.split(":").map(Number); move(selectedSlot, botMinutes(hour * 60 + minute, shift)); } }} /></label>
          {entriesEnabled && <fieldset disabled={locked || stale || !editable(selectedSlot) || selectedSlot.deleted} className="timeline-pop-actions">
            <button type="button" className="icon-btn" aria-label={selectedSlot.paused ? "Resume" : "Pause"} title={selectedSlot.paused ? "Resume" : "Pause"}
              onClick={() => edit(selectedSlot, { paused: !selectedSlot.paused })}>{selectedSlot.paused ? <Play size={15} aria-hidden /> : <Pause size={15} aria-hidden />}</button>
            <button type="button" className="icon-btn" aria-label={selectedSlot.skipped ? "Undo skip" : "Skip this day"} title={selectedSlot.skipped ? "Undo skip" : `Skip ${date}`}
              onClick={() => edit(selectedSlot, { skipped: !selectedSlot.skipped })}>{selectedSlot.skipped ? <CalendarCheck size={15} aria-hidden /> : <CalendarOff size={15} aria-hidden />}</button>
            <button type="button" className={`icon-btn${copied === selectedSlot.slug ? " is-on" : ""}`} aria-label="Copy" title="Copy this run"
              onClick={() => setCopied(selectedSlot.slug)}><Copy size={15} aria-hidden /></button>
            <span className="timeline-pop-paste"><input aria-label="Paste time" type="time" value={pasteTime} onChange={(event) => setPasteTime(event.target.value)} />
              <button type="button" className="icon-btn" aria-label="Paste daily repeat" title="Paste a daily repeat at this time"
                disabled={!copied || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(pasteTime)}
                onClick={() => {
                  const [hour, minute] = pasteTime.split(":").map(Number);
                  const asked = botMinutes(hour * 60 + minute, shift);
                  const given = allowed(asked, copyRanges);
                  paste(given);
                  // A typed time is a deliberate choice, so moving it silently
                  // would be the screen lying about what it did.
                  if (given !== asked) setFeedback({ error: false, text: `${displayClock(asked, shift)} would have run alongside another campaign on the same line. Pasted at ${displayClock(given, shift)} instead.` });
                }}><ClipboardPaste size={15} aria-hidden /></button></span>
            <button type="button" className="icon-btn is-danger" aria-label="Delete scheduled run" title="Delete this recurring run"
              onClick={() => setConfirmDelete(true)}><Trash2 size={15} aria-hidden /></button>
            {confirmDelete && <div className="timeline-pop-confirm"><p>Delete this recurring run? Its campaign and other runs stay.</p>
              <button type="button" className="btn btn-danger" onClick={() => remove(selectedSlot)}>Confirm delete run</button>
              <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>Cancel</button></div>}
          </fieldset>}
          {selectedSlot.deleted && <p className="timeline-pop-meta">Removed when you save. Reset to undo.</p>}
        </div>}
      </div>
    </section>
  </>;
}
