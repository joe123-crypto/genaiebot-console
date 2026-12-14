"use client";
import { useEffect, useRef, useState } from "react";
import { EntryTimeline } from "./entry-timeline";
import { ScheduleCounts } from "./schedule-counts";
import { canAddScheduleEntry, canEditSchedule, canEditScheduleEntries } from "@/src/lib/write-capabilities";
import { minutesOfDay, plural } from "@/src/lib/format";
import { SyncNotice, syncProblem, useRosterFreshness } from "@/app/_components/live-page";
import { SignedOutFacebookNotice, SignedOutTelegramNotice, StoppedLinesNotice } from "@/app/_components/line-notice";
import { loadFacebookLines } from "@/app/channels/facebook-actions";
import type { FacebookLine } from "@/src/lib/facebook-types";
import { loadTelegramLines } from "@/app/channels/telegram-actions";
import type { TelegramLine } from "@/src/lib/telegram-types";
import { useLineAvailability } from "@/app/_components/use-line-availability";
import { stoppedLines } from "@/src/domains/line-availability";
import type { SummaryWarning } from "./entry-timeline";
import { liveFetch, useLivePoll } from "@/app/_components/use-live";
import type { CampaignRow, LivePage, LiveSchedule } from "@/src/lib/live-types";
import type { SafetyContext } from "@/src/domains/send-safety";
import { useBotDiagnostics } from "@/app/_components/bot-diagnostics-context";
import { botDiagnosticsCard } from "@/app/_components/bot-diagnostics";
import { SummaryWarningCard } from "@/app/_components/summary-warning";
import { FloatingScheduleStatus } from "./floating-schedule-status";

export function LiveScheduleView({ initial, initialError, writable, readOnlyReason }: { initial: LiveSchedule | null; initialError?: string; writable: boolean; readOnlyReason?: string }) {
  const diagnostics = useBotDiagnostics();
  const [data, setData] = useState(initial);
  const rosterExpired = useRosterFreshness(data?.roster);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [now, setNow] = useState<number | null>(null);
  /** Held still while the timeline has a draft, so a poll cannot move the saved times out
   *  from under the operator mid-edit. Saving dispatches genaie:changed, which refetches
   *  immediately regardless of the interval. */
  const [editing, setEditing] = useState(false);
  /** Two of the send-safety warnings ask about the campaign rather than about
   *  its place in the day -- whether daily ad caps are on, how many captions it
   *  rotates. Read from the campaigns view on its own, the way the counts
   *  beside the card already read from theirs, so a failure here costs those
   *  two warnings and nothing else. */
  const [safetyContext, setSafetyContext] = useState<SafetyContext | undefined>(undefined);
  const latest = useRef(data); latest.current = data;
  useEffect(() => { const update = () => setNow(minutesOfDay(new Date(), data?.timezone)); update();
    const timer = setInterval(update, 15_000); return () => clearInterval(timer); }, [data?.timezone]);
  async function read(signal?: AbortSignal) {
    const query = new URLSearchParams();
    if (latest.current?.revision) query.set("since", latest.current.revision);
    try { const next = await liveFetch<LiveSchedule>("schedule", query, signal);
      if (signal?.aborted) return;
      setData(previous => next.unchanged && previous ? { ...previous, sync: next.sync, roster: next.roster } : next); setError(null);
    } catch (reason) { if (!signal?.aborted) setError(reason instanceof Error ? reason.message : "Schedule updates unavailable."); }
  }
  useEffect(() => { if (initial) return; const controller = new AbortController(); void read(controller.signal); return () => controller.abort(); }, [initial]);
  useEffect(() => {
    const controller = new AbortController();
    liveFetch<LivePage<CampaignRow>>("campaigns", new URLSearchParams(), controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        setSafetyContext({
          capsEnabled: page.context?.capSettings?.enabled,
          captionCounts: Object.fromEntries((page.rows ?? []).map((row) => [row.slug, row.captionCount])),
        });
      })
      .catch(() => { /* The schedule's own warnings do not depend on this. */ });
    return () => controller.abort();
  }, []);
  /** Facebook accounts that are not posting. Read once: a sign-in changes only
   *  when a check, a refresh or a post finds it gone, and Channels says more. */
  const [facebookDown, setFacebookDown] = useState<FacebookLine[]>([]);
  useEffect(() => {
    let live = true;
    loadFacebookLines()
      .then((view) => { if (live && view.availability === "on") setFacebookDown(view.lines.filter((line) => !line.hasSession || !line.signedIn)); })
      .catch(() => { /* Facebook is optional; the schedule never waits for it. */ });
    return () => { live = false; };
  }, []);
  /** The same for Telegram accounts. */
  const [telegramDown, setTelegramDown] = useState<TelegramLine[]>([]);
  useEffect(() => {
    let live = true;
    loadTelegramLines()
      .then((view) => { if (live && view.availability === "on") setTelegramDown(view.lines.filter((line) => !line.hasSession || !line.signedIn)); })
      .catch(() => { /* Telegram is optional; the schedule never waits for it. */ });
    return () => { live = false; };
  }, []);
  useLivePoll(read, !editing);
  const gate = canEditSchedule(writable, data?.writes);
  const addGate = canAddScheduleEntry(writable, data?.writes);
  const entryGate = canEditScheduleEntries(writable, data?.writes);
  /* Shared with the counts beside it: the store reads the gateway once for both. */
  const availability = useLineAvailability();
  const stopped = stoppedLines(availability.map, availability.summaries);
  /** Home's warnings beyond the overlaps, most urgent first: stale data puts
   *  every other card in doubt, and a stopped line is posting nothing now,
   *  where an overlap is only a risk. The timeline adds the overlaps last. */
  const warnings: SummaryWarning[] = [];
  if (rosterExpired || syncProblem(data?.sync, error)) warnings.push({ key: "sync", name: "The schedule may be out of date",
    priority: 80,
    render: (pager) => <SyncNotice compact sync={data?.sync} error={rosterExpired ? "Group discovery could not be verified. Posting counts are unavailable; your draft is kept." : error} pager={pager} /> });
  const diagnosticsCard = botDiagnosticsCard(diagnostics);
  if (diagnosticsCard) warnings.push(diagnosticsCard);
  // Keyed by the lines, so a line that stops while another card is in front still comes to the top.
  if (stopped.length) warnings.push({ key: `lines:${stopped.map(({ id }) => id).join(",")}`, count: stopped.length,
    name: `${plural(stopped.length, "line")} not posting`,
    render: (pager) => <StoppedLinesNotice compact state={availability} pager={pager} /> });
  if (facebookDown.length) warnings.push({ key: `facebook:${facebookDown.map(({ line }) => line).join(",")}`, count: facebookDown.length,
    name: `${plural(facebookDown.length, "Facebook account")} not posting`,
    render: (pager) => <SignedOutFacebookNotice lines={facebookDown} pager={pager} /> });
  if (telegramDown.length) warnings.push({ key: `telegram:${telegramDown.map(({ line }) => line).join(",")}`, count: telegramDown.length,
    name: `${plural(telegramDown.length, "Telegram account")} not posting`,
    render: (pager) => <SignedOutTelegramNotice lines={telegramDown} pager={pager} /> });
  const timeline = Boolean(data?.slots && data.date && data.timezone);
  const saveUnavailableReason = readOnlyReason ?? (gate.allowed ? undefined : gate.reason);
  const loadingWarnings = [...warnings];
  if (!timeline && saveUnavailableReason) loadingWarnings.push({ key: "capability", name: "Schedule controls limited", priority: 90,
    render: pager => <SummaryWarningCard heading="Schedule controls limited" rows={[saveUnavailableReason]} pager={pager} tone="neutral" /> });
  loadingWarnings.sort((a, b) => (b.priority ?? 60) - (a.priority ?? 60));
  return <>{!timeline && <FloatingScheduleStatus cards={loadingWarnings} />}{data?.slots && data.date && data.timezone ?
    <EntryTimeline slots={rosterExpired ? data.slots.map(slot => ({ ...slot, targetCount: 0, accounts: {} })) : data.slots} nowMinutes={now ?? 0} timezone={data.timezone} date={data.date} warnings={warnings} lines={availability.map}
      saveUnavailableReason={saveUnavailableReason}
      entriesUnavailableReason={entryGate.allowed ? undefined : entryGate.reason}
      addUnavailableReason={addGate.allowed ? undefined : addGate.reason}
      onEditingChange={setEditing}
      safetyContext={safetyContext}
      summary={<ScheduleCounts campaignsToday={new Set(data.slots.map((slot) => slot.slug)).size} />} /> : <p role="status">Loading the live schedule…</p>}</>;
}
