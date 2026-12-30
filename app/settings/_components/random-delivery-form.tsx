"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { saveRandomDeliveryAction } from "@/app/settings/actions";
import { notifyLiveChange, useLivePoll } from "@/app/_components/use-live";
import { RANDOM_DELIVERY_WINDOW } from "@/src/domains/random-delivery";
import type { RandomDelivery } from "@/src/lib/types";
import type { WriteGate } from "@/src/lib/write-capabilities";

function DeliveryOption({ balance, enabled, revision, gate, children }: {
  balance?: boolean; enabled: boolean; revision: string; gate: WriteGate; children: ReactNode;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(enabled);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const disabled = !gate.allowed || pending || message?.error === false;
  function save() {
    if (disabled || draft === enabled) return;
    startTransition(async () => {
      try {
        const result = balance ? await saveRandomDeliveryAction(draft, revision, "balance")
          : await saveRandomDeliveryAction(draft, revision);
        setMessage(result.ok ? { error: false, text: balance
          ? "Workload preference saved. The bot applies it on its next refresh."
          : "Delivery setting saved. In-flight ads finish normally." }
          : { error: true, text: result.detail });
        if (result.ok) { notifyLiveChange(); router.refresh(); }
      } catch {
        setMessage({ error: true, text: "The save could not be confirmed. Refresh before retrying. Your selection is kept." });
      }
    });
  }
  return <section className="card card-pad">
    <label><input type="checkbox" checked={draft} disabled={disabled}
      onChange={event => { setDraft(event.target.checked); setMessage(null); }} /> {balance ? "Balance account workloads" : "Random delivery"}</label>
    {children}
    {!gate.allowed ? <p className="card-note">{gate.reason}</p> : null}
    <button type="button" className="btn" disabled={disabled || draft === enabled} onClick={save}>
      {pending ? "Saving…" : balance ? "Save workload balancing" : "Save random delivery"}
    </button>
    {message ? <p role={message.error ? "alert" : "status"}>{message.text}</p> : null}
  </section>;
}

export function RandomDeliveryForm({ delivery, gate, balanceGate }: {
  delivery: RandomDelivery; gate: WriteGate; balanceGate?: WriteGate;
}) {
  const router = useRouter();
  useLivePoll(async () => { router.refresh(); });
  const balance = delivery.balance;
  const access: WriteGate = !gate.allowed ? gate : !balanceGate || !balance
    ? { allowed: false, reason: "Update the companion bot to balance account workloads." }
    : !balanceGate.allowed ? balanceGate
    : !delivery.enabled || delivery.effectiveMode !== "random" || delivery.status !== "ready"
    ? { allowed: false, reason: "Enable Random delivery and wait for it to become active. Your saved preference is kept." }
    : balanceGate;
  return <div className="page-stack">
    <DeliveryOption key={delivery.revision} enabled={delivery.enabled} revision={delivery.revision} gate={gate}>
      <p className="card-note">Send at random times during {RANDOM_DELIVERY_WINDOW}, mixing individual ads across campaigns, platforms and accounts. Keep existing weekdays, recurring volume, assignments and caps.</p>
      <p className="card-note">Changes apply immediately. Turning this off restores future fixed runs. Missed fixed times are not replayed. Campaigns without recurring runs stay excluded.</p>
    </DeliveryOption>
    <DeliveryOption key={`balance-${balance?.revision}-${delivery.revision}`} balance enabled={balance?.enabled ?? false}
      revision={balance?.revision ?? ""} gate={access}>
      <p className="card-note">Prioritize accounts that are behind on today’s assigned work while respecting existing posting limits and group assignments.</p>
    </DeliveryOption>
  </div>;
}
