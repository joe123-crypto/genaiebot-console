"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveRandomDeliveryAction } from "@/app/settings/actions";
import { notifyLiveChange, useLivePoll } from "@/app/_components/use-live";
import { RandomDeliveryStatus } from "@/app/_components/random-delivery-status";
import { RANDOM_DELIVERY_WINDOW } from "@/src/domains/random-delivery";
import type { RandomDelivery } from "@/src/lib/types";
import type { WriteGate } from "@/src/lib/write-capabilities";

export function RandomDeliveryForm({ delivery, gate }: { delivery: RandomDelivery; gate: WriteGate }) {
  const router = useRouter();
  useLivePoll(async () => { router.refresh(); });
  const [draft, setDraft] = useState(delivery.enabled);
  const [baseline, setBaseline] = useState(delivery.revision);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [pending, startTransition] = useTransition();
  if (baseline !== delivery.revision) {
    setBaseline(delivery.revision);
    setDraft(delivery.enabled);
    setAccepted(false);
  }
  function save() {
    if (!gate.allowed || pending || accepted || draft === delivery.enabled) return;
    startTransition(async () => {
      try {
        const result = await saveRandomDeliveryAction(draft, baseline);
        setMessage(result.ok ? { error: false, text: "Delivery setting saved. The bot applies it immediately; in-flight ads finish normally." }
          : { error: true, text: result.detail });
        if (result.ok) { setAccepted(true); notifyLiveChange(); router.refresh(); }
      } catch {
        setMessage({ error: true, text: "The save could not be confirmed. Refresh before retrying; your selection is kept." });
      }
    });
  }
  return <div className="page-stack">
    <section className="card card-pad">
      <label><input type="checkbox" checked={draft} disabled={!gate.allowed || pending || accepted}
        onChange={event => { setDraft(event.target.checked); setMessage(null); }} /> Random delivery</label>
      <p className="card-note">Send at random times during {RANDOM_DELIVERY_WINDOW}, mixing individual ads across campaigns, platforms and accounts. Keep existing weekdays, recurring volume, assignments and caps.</p>
      <p className="card-note">Changes apply immediately. Turning this off restores future fixed runs; missed fixed times are not replayed. Campaigns without recurring runs stay excluded.</p>
      {!gate.allowed ? <p className="card-note">{gate.reason}</p> : null}
      <button type="button" className="btn" disabled={!gate.allowed || pending || accepted || draft === delivery.enabled} onClick={save}>{pending ? "Saving…" : "Save random delivery"}</button>
      {message ? <p role={message.error ? "alert" : "status"}>{message.text}</p> : null}
    </section>
    <RandomDeliveryStatus delivery={delivery} breakdown />
  </div>;
}
