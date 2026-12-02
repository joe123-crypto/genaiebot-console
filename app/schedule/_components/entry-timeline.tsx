"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { activeSlot, clashes, firstSafeStart, nextUp, PREFERRED_START, runEndsAt, runningNow, slotKey } from "@/src/domains/schedule";
import { AddCampaigns } from "./add-campaigns";
import type { CampaignRow } from "@/src/lib/live-types";
import type { DaySlot } from "@/src/domains/schedule";
import { campaignTitle, clockLabel, plural, worstCaseRunSeconds } from "@/src/lib/format";
import { botMinutes, displayClock, displayTimelineClock, zoneShiftMinutes } from "@/src/lib/timezone";
import { useDisplayTimezone } from "@/app/_components/timezone-context";
import { Disclosure } from "@/app/_components/disclosure";
import { CardStack } from "@/app/_components/card-stack";
import type { StackCard } from "@/app/_components/card-stack";
import { CalendarCheck, CalendarOff, CheckCircle2, ClipboardPaste, Copy, Pause, Play, Trash2, X } from "lucide-react";
import { notifyLiveChange } from "@/app/_components/use-live";
import { saveScheduleAction, saveScheduleEntriesAction } from "@/app/schedule/actions";
import type { ScheduleEntriesRequest, ScheduleEntryChange } from "@/src/lib/types";

const POP_WIDTH = 270;
/** Rough popover height, only used to decide whether it opens below or above its bar. */
const POP_ESTIMATE = 180;
const OVERLAP_PREVIEW_COUNT = 5;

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
export function EntryTimeline({ slots: serverSlots, nowMinutes, timezone, date, saveUnavailableReason, entriesUnavailableReason, summary, warnings = [], onEditingChange }: {
  slots: DaySlot[]; nowMinutes: number; timezone: string; date: string;
  saveUnavailableReason?: string; entriesUnavailableReason?: string; summary?: ReactNode; warnings?: SummaryWarning[];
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
  const selectedSlot = view.find((slot) => slotKey(slot) === selected);
  const groups = new Map<string, DaySlot[]>();
  for (const slot of ordered(view)) groups.set(slot.slug, [...(groups.get(slot.slug) ?? []), slot]);
  const activeView = dirty ? view : view.flatMap((slot) => {
    if (slot.scheduleEdit?.status !== "pending") return [slot];
    if (slot.confirmed) return [{ ...slot, ...slot.confirmed, time: clockLabel(slot.confirmed.minutes) }];
    const minutes = slot.scheduleEdit.confirmedMinutes;
    return typeof minutes === "number" ? [{ ...slot, minutes, time: clockLabel(minutes) }] : [];
  });
  const running = runningNow(activeView, nowMinutes);
  /** Keyed by the minute the run was judged at, not just the slot: a pending move is judged at
   * its confirmed time while its bar is drawn at the unconfirmed one, and highlighting that bar
   * would call a run active before it starts. */
  const runningAt = new Map(running.map((slot) => [slotKey(slot), slot.minutes]));
  const upcoming = nextUp(activeView, nowMinutes);
  const found = clashes(dirty ? view : activeView);
  const overlapWarnings = found.map((clash) => <div key={`${clash.account}-${slotKey(clash.current)}-${slotKey(clash.next)}`}>
    On the {clash.account} line, {label(clash.current)} can still be sending at {displayTimelineClock(clash.finishes, shift)}, after {label(clash.next)} starts at {shown(clash.next)}.
  </div>);
  const moreWarnings = overlapWarnings.slice(OVERLAP_PREVIEW_COUNT);
  const hasMoreWarnings = moreWarnings.length > 0;
  const overlapCard = (pager: ReactNode) => <div className="banner schedule-overlap" ref={warningCard}>
    <div role="status"><div className="card-stack-head"><strong>Two runs on one line could overlap.</strong>{pager}</div>
      {overlapWarnings.slice(0, OVERLAP_PREVIEW_COUNT)}
    </div>
    {hasMoreWarnings && <details className="schedule-overlap-disclosure" onKeyDown={(event) => {
      const disclosure = event.currentTarget;
      if (event.key !== "Escape" || !disclosure.open) return;
      event.stopPropagation();
      disclosure.open = false;
      disclosure.querySelector("summary")?.focus();
    }}>
      <summary><span>Show {moreWarnings.length} more</span><span>Show fewer</span></summary>
      <div className="schedule-overlap-extra" role="region" aria-label="Additional overlap warnings" tabIndex={0}>
        {moreWarnings}
      </div>
    </details>}
  </div>;
  const cards: SummaryWarning[] = found.length
    ? [...warnings, { key: "overlaps", name: plural(found.length, "possible overlap"), count: found.length, render: overlapCard }]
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
  function paste(minutes: number) {
    if (!copied || locked || saving.current || stale) return;
    const source = view.find((slot) => slot.slug === copied && !slot.deleted);
    if (!source || !editable(source)) return;
    const entry: DaySlot = { ...source, entryId: crypto.randomUUID(), minutes, time: clockLabel(minutes), paused: false, skipped: false, deleted: false,
      confirmed: null, recurrence: { timezone, weekdays: [0, 1, 2, 3, 4, 5, 6] } };
    setDraft((previous) => ({ date, base: touch(previous, entry), slots: [...(previous?.slots ?? slots), entry] }));
    setSelection({ key: slotKey(entry) });
    setConfirmDelete(false);
    setFeedback(null);
  }
  /**
   * Puts chosen campaigns on the day as unsaved bars.
   *
   * Each is placed against the day as it stands including the ones added just
   * before it, not against the saved day: two campaigns chosen together would
   * otherwise be handed the same minute and collide on arrival.
   *
   * The bar is built the way `paste` builds one -- a fresh `entryId`, a daily
   * recurrence, nothing confirmed -- so it travels the same route to the bot
   * and is saved as `create`. Two fields cannot be taken from the row as they
   * stand:
   *
   * - `scheduleEdit.editable` is false on any campaign that keeps its runs in
   *   entries ("Use the independent schedule entry controls"), which is about
   *   the campaign's own legacy time, not about this new run. Left as-is the
   *   bar could be neither dragged nor saved.
   * - `campaignEnabled` is the operator's switch, which is `storeEnabled`. A
   *   campaign with no runs is reported `enabled: false` because it posts
   *   nothing, and reading that would paint "Campaign off" on a campaign that
   *   is switched on and drop the bar out of the overlap maths.
   */
  function addCampaigns(rows: CampaignRow[]) {
    if (locked || stale || saving.current) return;
    setFeedback(null);
    setDraft((previous) => {
      let next = previous?.slots ?? slots;
      const base = new Map(previous?.base);
      for (const row of rows) {
        if (!row.scheduleEdit) continue;
        const candidate: DaySlot = { slug: row.slug, name: row.name, minutes: PREFERRED_START, time: clockLabel(PREFERRED_START),
          targetCount: row.targetCount, accounts: row.accounts, entryId: crypto.randomUUID(),
          paused: false, skipped: false, deleted: false, confirmed: null,
          campaignEnabled: row.storeEnabled ?? row.enabled,
          recurrence: { timezone, weekdays: [0, 1, 2, 3, 4, 5, 6] },
          scheduleEdit: { ...row.scheduleEdit, editable: true } };
        const minutes = firstSafeStart(candidate, next);
        const entry = { ...candidate, minutes, time: clockLabel(minutes) };
        // `baseline` of a run the server does not have is null, which is how a
        // created run records that it must stay absent server-side.
        if (!base.has(slotKey(entry))) base.set(slotKey(entry), baseline(saved.get(slotKey(entry))));
        next = [...next, entry];
      }
      return { date, base, slots: next };
    });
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
        paused: Boolean(slot.paused), skipped: Boolean(slot.skipped), deleted: Boolean(slot.deleted) })) };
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
    move(slot, snap(state.minutes + (event.clientX - state.startX) / state.width * 1440));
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
    if (values[event.key] !== undefined) { event.preventDefault(); move(slot, Math.max(0, Math.min(1439, values[event.key]))); }
  }

  return <>
    <Disclosure className="home-summary" label={`Summary · ${plural(warningCount, "warning")}`}>
      <div className="schedule-summary">
        {cards.length > 0
          ? <CardStack label="Warnings" cards={cards} />
          : <div className="banner banner-ok" role="status"><CheckCircle2 size={17} aria-hidden style={{ flex: "0 0 auto", marginTop: 1 }} />
              <span><strong>No overlaps.</strong> Every run finishes before the next one on its line starts.</span></div>}
        {summary}
      </div>
    </Disclosure>
    <section className="card day-timeline" ref={timelineCard} aria-labelledby="day-timeline-title">
      <div className="card-head"><h2 className="card-title" id="day-timeline-title">Day timeline</h2>
        <div className="timeline-actions">{draft && <button type="button" className="btn" onClick={reset} disabled={locked}>Reset</button>}
          {/* Beside Save, never in place of it: adding a bar only drafts it, and
              the day is unchanged until the operator saves. */}
          <AddCampaigns exclude={[...new Set(view.map((slot) => slot.slug))]}
            disabled={locked || stale || !entriesEnabled}
            reason={entriesUnavailableReason ?? saveUnavailableReason}
            onAdd={addCampaigns} />
          <button type="button" className="btn btn-primary" title={saveUnavailableReason} disabled={pending || Boolean(saveUnavailableReason) || !date || (!uncertain && (!dirty || stale))} onClick={save}>
            {pending ? "Saving…" : uncertain ? "Retry original request" : "Save changes"}</button></div>
      </div>
      <div className="timeline-feedback" tabIndex={0} role="group" aria-label="Schedule feedback">
        {saveUnavailableReason && <p className="card-note">{saveUnavailableReason}</p>}
        {!saveUnavailableReason && entriesUnavailableReason && <p className="card-note">{entriesUnavailableReason}</p>}
        {feedback && <p className={feedback.error ? "caption-error" : "card-note"} role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
        {stale && !uncertain && <p className="caption-error" role="alert">The schedule changed while you were editing. Reset to load the latest times.</p>}
        {holdPoll && <p className="card-note" role="status">Live updates are paused while you have unsaved changes.</p>}
        <p className="card-note" role="status">{dirty ? "Unsaved changes. The bot still runs the saved schedule until you save." : "Saved schedule. Pending updates retain their last-confirmed times."}</p>
      </div>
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
              <span className="timeline-entry-name" title={`${label(campaignSlots[0])} · ${plural(campaignSlots[0].targetCount, "group")}`}><span className="cell-strong">{label(campaignSlots[0])}</span> <span className="card-note">· {plural(campaignSlots[0].targetCount, "group")}</span></span>
              {campaignSlots.map((slot, index) => {
                const base = saved.get(slotKey(slot)), moved = base && base.minutes !== slot.minutes;
                return <div className="timeline-entry-label" key={slotKey(slot)}>
                  <button type="button" className="timeline-label-button" aria-haspopup="dialog" onClick={(event) => { suppressClick.current = false; openOptions(slot, event.currentTarget); }} aria-label={`${label(slot)} run ${index + 1} options`}>
                    {campaignSlots.length > 1 && `${index + 1}. `}{moved && <><span className="timeline-was">{shown(base)}</span> → </>}<strong>{shown(slot)}</strong></button>
                  {" "}<span className="timeline-range">→ {displayTimelineClock(runEndsAt(slot), shift)} · {Math.round(worstCaseRunSeconds(slot.targetCount) / 60)}m</span>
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
              if (bounds.width) paste(snap((event.clientX - bounds.left) / bounds.width * 1440));
            }}>
              {campaignSlots.map((slot, index) => {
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
                onClick={() => { const [hour, minute] = pasteTime.split(":").map(Number); paste(botMinutes(hour * 60 + minute, shift)); }}><ClipboardPaste size={15} aria-hidden /></button></span>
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
