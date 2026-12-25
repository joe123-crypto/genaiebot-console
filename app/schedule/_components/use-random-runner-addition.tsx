"use client";

import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import Link from "next/link";
import { AddCampaignDialog, type RunnerCampaignSelection } from "./add-campaign-dialog";
import { addRandomRunnerCampaignAction } from "@/app/schedule/actions";
import { SummaryWarningCard } from "@/app/_components/summary-warning";
import { liveFetch, notifyLiveChange, useLivePoll } from "@/app/_components/use-live";
import { randomRunnerCampaignProblem, randomRunnerModeProblem } from "@/src/domains/random-delivery";
import { BOT_TIMEZONE } from "@/src/config";
import type { CampaignRow, LiveSchedule } from "@/src/lib/live-types";
import type { Campaign, ScheduleEntriesRequest } from "@/src/lib/types";
import type { WriteGate } from "@/src/lib/write-capabilities";
import type { SummaryWarning } from "./entry-timeline";

type Operation = RunnerCampaignSelection & { request: ScheduleEntriesRequest };
type Feedback = { slug: string; name: string; pending: boolean };

/** Kept in LiveScheduleView, outside the mode-dependent dashboard. Closing a
 * dialog or switching to the fixed timeline cannot drop an uncertain receipt. */
export function useRandomRunnerAddition({ data, gate, unavailableReason }: {
  data: LiveSchedule | null; gate: WriteGate; unavailableReason?: string;
}) {
  const [open, setOpen] = useState(false);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<string>();
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const busy = useRef(false);
  const permissionReason = gate.allowed ? undefined : gate.reason;
  const reason = permissionReason ?? unavailableReason ?? randomRunnerModeProblem(data?.randomDelivery) ??
    (!data?.date || !/^\d{4}-\d{2}-\d{2}$/.test(data.date) || data.timezone !== BOT_TIMEZONE
      ? "The campaign day could not be verified. Refresh before adding a campaign." : undefined);

  useEffect(() => { if (reason) setOpen(false); }, [reason]);

  async function perform(saved: Operation) {
    if (busy.current || permissionReason) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    setFeedback(null);
    try {
      const outcome = await addRandomRunnerCampaignAction(saved.request);
      if (!outcome.ok) {
        setUncertain(Boolean(outcome.uncertain) || (uncertain && !outcome.receiptChecked));
        setError(outcome.detail);
        return;
      }
      setUncertain(false);
      setOperation(null);
      setOpen(false);
      setFeedback({ slug: saved.campaign.slug, name: saved.campaign.name || saved.campaign.slug,
        pending: outcome.entries.some(entry => entry.scheduleEdit?.status === "pending") });
    } catch {
      setUncertain(true);
      setError("The campaign may have been added. Retry the original request to check its receipt.");
    } finally {
      busy.current = false;
      setPending(false);
      notifyLiveChange();
    }
  }

  function add(campaign: CampaignRow, time: string, weekdays: number[]): string | undefined {
    if (reason) return reason;
    if (busy.current || uncertain) return "Resolve the previous runner addition before adding another campaign.";
    const problem = randomRunnerCampaignProblem(campaign);
    if (problem) return problem;
    const saved: Operation = { campaign, time, weekdays,
      request: { operationId: crypto.randomUUID(), date: data!.date!, timezone: data!.timezone!, changes: [{
        slug: campaign.slug, entryId: crypto.randomUUID(), expectedRevision: campaign.scheduleEdit!.revision,
        create: true, time, weekdays, paused: false, skipped: false, deleted: false,
      }] } };
    setOperation(saved);
    void perform(saved);
  }

  // Confirmation is scoped to this one addition, including recurrences that
  // do not appear in today's slots. A failed read retains the pending message.
  async function confirm(signal?: AbortSignal) {
    if (!feedback?.pending) return;
    try {
      const result = await liveFetch<{ campaign: Campaign | null }>("campaign", new URLSearchParams({ slug: feedback.slug }), signal);
      if (!signal?.aborted && result.campaign?.scheduleStatus === "ready" && result.campaign.cronEnabled === true) {
        setFeedback(current => current?.slug === feedback.slug ? { ...current, pending: false } : current);
      }
    } catch { /* The last confirmed save still stands. */ }
  }
  useEffect(() => {
    if (!feedback?.pending) return;
    const controller = new AbortController();
    void confirm(controller.signal);
    return () => controller.abort();
  }, [feedback?.slug, feedback?.pending]);
  useLivePoll(confirm, Boolean(feedback?.pending));

  const retry = () => { if (operation) void perform(operation); };
  const status: SummaryWarning[] = [];
  if (pending || error || feedback) {
    const heading = pending ? "Adding campaign to runner" : error ? "Runner addition needs attention" : "Campaign added to runner";
    const message = pending ? "Saving the recurring run…" : error ?? `${feedback!.name} was added.${feedback!.pending ? " Scheduler confirmation is pending; the bot will retry automatically." : " Its saved time will be used in normal mode."}`;
    status.push({ key: "runner-addition", name: heading, priority: error ? 100 : pending ? 40 : 20,
      render: pager => <SummaryWarningCard heading={heading} rows={[message]} alert={Boolean(error)} pager={pager}
        tone={error ? undefined : feedback && !feedback.pending ? "success" : "neutral"}
        footer={<div className="random-runner-status-actions">
          {uncertain && <button type="button" className="btn" disabled={pending || Boolean(permissionReason)} title={permissionReason} onClick={retry}>Retry original request</button>}
          {(operation || feedback) && <Link prefetch={false} href={`/campaigns/${operation?.campaign.slug ?? feedback?.slug}`}>Review campaign</Link>}
          {!pending && !uncertain && <button type="button" className="btn" onClick={() => { setError(undefined); setFeedback(null); }}>Dismiss</button>}
        </div>} /> });
  }
  const blocked = reason ?? (pending ? "A runner addition is being saved." : uncertain ? "Resolve the previous runner addition before adding another campaign." : undefined);
  return {
    action: <button type="button" className="btn random-runner-add" disabled={Boolean(blocked)} title={blocked}
      onClick={() => setOpen(true)}><Plus size={16} aria-hidden />Add campaign</button>,
    dialog: open && !reason ? <AddCampaignDialog mode="random" timezone={data!.timezone!} close={() => setOpen(false)} add={add}
      runner={{ pending, uncertain, error, unavailableReason: reason, selection: operation ?? undefined, retry }} /> : null,
    statuses: status,
    unresolvedReason: pending || uncertain ? "Resolve the previous runner addition before adding another campaign." : undefined,
  };
}
