"use client";

import { PageNotice } from "@/app/_components/console-status";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setCampaignDeliveryModeAction } from "@/app/campaigns/actions";
import { notifyLiveChange } from "@/app/_components/use-live";
import { useDisplayTimezone } from "@/app/_components/timezone-context";
import { displayStamp } from "@/src/lib/timezone";
import type { DeliveryMode, DeliveryWindow } from "@/src/lib/types";
import type { WriteGate } from "@/src/lib/write-capabilities";

export function DeliveryDetails({ delivery }: { delivery: DeliveryWindow }) {
  const zone = useDisplayTimezone();
  return <div className="card-note">
    <p>Delivery window: {displayStamp(delivery.startAt, zone)} – {displayStamp(delivery.endAt, zone)} ({zone}).</p>
    <p>{delivery.pendingCount} pending · {delivery.deferredCount} deferred{delivery.uncertainCount ? ` · ${delivery.uncertainCount} uncertain` : ""}</p>
    {Object.entries(delivery.estimatedFinishByLine).map(([line, at]) =>
      <p key={line}>{line}: estimated finish {displayStamp(at, zone)}</p>)}
    {delivery.insufficientCapacity ? <PageNotice heading="Delivery capacity needs attention">Delivery capacity is insufficient or targets were deferred. Review this line’s workload and delivery results.</PageNotice> : null}
  </div>;
}

export function CampaignDelivery({ slug, mode = "standard", delivery, gate, randomDelivery = false }: {
  randomDelivery?: boolean; slug: string; mode?: DeliveryMode; delivery?: DeliveryWindow; gate: WriteGate;
}) {
  if (randomDelivery) gate = { allowed: false, reason: "Workspace random delivery is active. This saved posting pace applies when fixed scheduling resumes." };
  const router = useRouter();
  const [baseline, setBaseline] = useState(mode);
  const [saved, setSaved] = useState(mode);
  const [draft, setDraft] = useState(mode);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  if (mode !== baseline) {
    setBaseline(mode);
    setSaved(mode);
    setDraft(mode);
    setFeedback(null);
  }
  function save() {
    if (!gate.allowed || pending || draft === saved) return;
    const target = draft;
    startTransition(async () => {
      try {
        const result = await setCampaignDeliveryModeAction(slug, target);
        if (!result.ok) { setFeedback({ error: true, text: result.detail }); return; }
        setSaved(target);
        setFeedback({ error: false, text: "Delivery mode saved. It applies to the next occurrence that has not been planned yet." });
        notifyLiveChange();
        router.refresh();
      } catch {
        setFeedback({ error: true, text: "The save could not be confirmed. Refresh the campaign before retrying; your selection is kept here." });
      }
    });
  }
  return <section className="card card-pad" aria-labelledby="campaign-delivery-title">
    <h2 className="card-title" id="campaign-delivery-title">Posting pace</h2>
    <label><input type="checkbox" checked={draft === "spread"} disabled={!gate.allowed || pending}
      onChange={event => { setDraft(event.target.checked ? "spread" : "standard"); setFeedback(null); }} /> Spread delivery</label>
    <p className="card-note">Opt this campaign into a trial that spreads posts across a workload-based window, with varied group order and breaks. Campaigns using the same WhatsApp line share its pacing. Unfinished posts are deferred when the window ends.</p>
    {!gate.allowed ? <p className="card-note">{gate.reason}</p> : null}
    <button type="button" className="btn" disabled={!gate.allowed || pending || draft === saved} onClick={save}>
      {pending ? "Saving…" : "Save posting pace"}
    </button>
    {feedback ? <p className={feedback.error ? "caption-error" : "card-note"} role={feedback.error ? "alert" : "status"}>{feedback.text}</p> : null}
    {delivery && !randomDelivery ? <DeliveryDetails delivery={delivery} /> : null}
  </section>;
}
