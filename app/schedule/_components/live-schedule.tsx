"use client";
import { useEffect, useRef, useState } from "react";
import { randomDeliveryActive } from "@/src/domains/random-delivery";
import { RandomDeliveryDashboard } from "./random-delivery-dashboard";
import { EntryTimeline } from "./entry-timeline";
import { ScheduleCounts } from "./schedule-counts";
import { useRandomRunnerAddition } from "./use-random-runner-addition";
import { canAddScheduleEntry, canEditSchedule, canEditScheduleEntries } from "@/src/lib/write-capabilities";
import { minutesOfDay, plural } from "@/src/lib/format";
import { SyncNotice, syncProblem, useRosterFreshness } from "@/app/_components/live-page";
import { SignedOutFacebookNotice, SignedOutTelegramNotice, StoppedLinesNotice } from "@/app/_components/line-notice";
import { useHomeChannelStatus } from "./use-home-channel-status";
import { stoppedLines } from "@/src/domains/line-availability";
import type { SummaryWarning } from "./entry-timeline";
import { liveFetch, useLivePoll } from "@/app/_components/use-live";
import type { CampaignRow, LivePage, LiveSchedule } from "@/src/lib/live-types";
import type { SafetyContext } from "@/src/domains/send-safety";
import { SummaryWarningCard } from "@/app/_components/summary-warning";
import { ConsoleStatusCards } from "@/app/_components/console-status";

export function LiveScheduleView({ initial, initialError, writable, readOnlyReason }: { initial: LiveSchedule | null; initialError?: string; writable: boolean; readOnlyReason?: string }) {
  const [data, setData] = useState(initial);
  const rosterExpired = useRosterFreshness(data?.roster);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [now, setNow] = useState<number | null>(null);
  /** Held still while the timeline has a draft, so a poll cannot move the saved times out
   *  from under the operator mid-edit. Saving dispatches genaie:changed, which refetches
   *  immediately regardless of the interval. */
  const [editing, setEditing] = useState(false);
  const randomMode = randomDeliveryActive(data?.randomDelivery);
  // A mode change can arrive through an explicit refresh while a draft holds polling.
  useEffect(() => { if (randomMode) setEditing(false); }, [randomMode]);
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
  const channels = useHomeChannelStatus();
  const facebookDown = channels.facebook.health === "live" && channels.facebook.availability === "on"
    ? channels.facebook.lines.filter(line => !line.hasSession || !line.signedIn) : [];
  const telegramDown = channels.telegram.health === "live" && channels.telegram.availability === "on"
    ? channels.telegram.lines.filter(line => !line.hasSession || !line.signedIn) : [];
  useLivePoll(read, randomMode || !editing);
  const gate = canEditSchedule(writable, data?.writes);
  const addGate = canAddScheduleEntry(writable, data?.writes);
  const entryGate = canEditScheduleEntries(writable, data?.writes);
  const runner = useRandomRunnerAddition({ data, gate: addGate, unavailableReason: readOnlyReason ??
    (rosterExpired || syncProblem(data?.sync, error) ? "Live schedule data is out of date. Refresh before adding a campaign." : undefined) });
  /* Shared with the counts beside it: the store reads the gateway once for both. */
  const availability = channels.whatsapp;
  const stopped = availability.accountsHealth === "live" ? stoppedLines(availability.map, availability.summaries) : [];
  const unavailable = [
    ...(availability.accountsHealth === "error" || availability.accountsHealth === "stale" ? ["WhatsApp account status"] : []),
    ...(availability.summariesHealth === "error" || availability.summariesHealth === "stale" ? ["WhatsApp group counts"] : []),
    ...(["facebook", "telegram"] as const).flatMap(channel => channels[channel].health === "error" || channels[channel].health === "stale"
      ? [channel === "facebook" ? "Facebook" : "Telegram"] : []),
  ];
  /** Home's warnings beyond the overlaps, most urgent first: stale data puts
   *  every other card in doubt, and a stopped line is posting nothing now,
   *  where an overlap is only a risk. The timeline adds the overlaps last. */
  const warnings: SummaryWarning[] = [...runner.statuses];
  if (rosterExpired || syncProblem(data?.sync, error)) warnings.push({ key: "sync", name: "The schedule may be out of date",
    priority: 80,
    render: (pager) => <SyncNotice compact sync={data?.sync} error={rosterExpired ? "Group discovery could not be verified. Posting counts are unavailable; your draft is kept." : error} pager={pager} /> });
  if (unavailable.length) warnings.push({ key: `channels:${unavailable.join(",")}`, name: "Channel status unavailable",
    render: pager => <SummaryWarningCard heading="Channel status unavailable" rows={[`${unavailable.join(", ")} could not be refreshed. Last available values are labeled in the summary and excluded from current totals.`]} pager={pager} /> });
  // Keyed by the lines, so a line that stops while another card is in front still comes to the top.
  if (stopped.length) warnings.push({ key: `lines:${stopped.map(({ id }) => id).join(",")}`, count: stopped.length,
    name: `${plural(stopped.length, "line")} not posting`,
    render: (pager) => <StoppedLinesNotice compact state={{ ...availability, summaries: availability.summariesHealth === "live" ? availability.summaries : null }} pager={pager} /> });
  if (facebookDown.length) warnings.push({ key: `facebook:${facebookDown.map(({ line }) => line).join(",")}`, count: facebookDown.length,
    name: `${plural(facebookDown.length, "Facebook account")} not posting`,
    render: (pager) => <SignedOutFacebookNotice lines={facebookDown} pager={pager} /> });
  if (telegramDown.length) warnings.push({ key: `telegram:${telegramDown.map(({ line }) => line).join(",")}`, count: telegramDown.length,
    name: `${plural(telegramDown.length, "Telegram account")} not posting`,
    render: (pager) => <SignedOutTelegramNotice lines={telegramDown} pager={pager} /> });
  const timeline = Boolean(data?.slots && data.date && data.timezone);
  const saveUnavailableReason = readOnlyReason ?? (gate.allowed ? undefined : gate.reason);
  const loadingWarnings = [...warnings];
  if (!randomMode && !timeline && saveUnavailableReason) loadingWarnings.push({ key: "capability", name: "Schedule controls limited", priority: 90,
    render: pager => <SummaryWarningCard heading="Schedule controls limited" rows={[saveUnavailableReason]} pager={pager} tone="neutral" /> });
  loadingWarnings.sort((a, b) => (b.priority ?? 60) - (a.priority ?? 60));
  if (randomMode && data?.randomDelivery) return <>
    {runner.dialog}
    <ConsoleStatusCards cards={loadingWarnings} />
    <RandomDeliveryDashboard delivery={data.randomDelivery} action={runner.action} summary={<ScheduleCounts mode="random" channels={channels} campaignsToday={0} />} />
  </>;
  return <>{runner.dialog}{!timeline && <ConsoleStatusCards cards={loadingWarnings} />}{data?.slots && data.date && data.timezone ?
    <EntryTimeline slots={rosterExpired ? data.slots.map(slot => ({ ...slot, targetCount: 0, accounts: {} })) : data.slots} nowMinutes={now ?? 0} timezone={data.timezone} date={data.date} warnings={warnings} lines={availability.map}
      saveUnavailableReason={saveUnavailableReason}
      entriesUnavailableReason={entryGate.allowed ? undefined : entryGate.reason}
      addUnavailableReason={runner.unresolvedReason ?? (addGate.allowed ? undefined : addGate.reason)}
      onEditingChange={setEditing}
      safetyContext={safetyContext}
      summary={<ScheduleCounts channels={channels} campaignsToday={new Set(data.slots.map((slot) => slot.slug)).size} />} /> : <p role="status">Loading the live schedule…</p>}</>;
}
