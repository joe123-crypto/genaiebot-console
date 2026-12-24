"use client";

import type { RandomDelivery } from "@/src/lib/types";
import { RANDOM_DELIVERY_WINDOW, randomDeliveryActive, randomDeliveryCounts } from "@/src/domains/random-delivery";
import { displayStamp } from "@/src/lib/timezone";

export function RandomDeliveryStatus({ delivery, breakdown = false }: { delivery?: RandomDelivery; breakdown?: boolean }) {
  if (!randomDeliveryActive(delivery) || !delivery) return null;
  return <section className="card card-pad" aria-label="Random delivery progress">
    <h2 className="card-title">Random delivery</h2>
    <p className="card-note">{RANDOM_DELIVERY_WINDOW}. Individual ads mix across campaigns, platforms and accounts, with at least 30 minutes between ads to the same destination.</p>
    {delivery.status === "pending" ? <p role="status">Delivery mode is being applied. Waiting for the bot to confirm its current mode.</p> : null}
    <p>{randomDeliveryCounts(delivery.counts)}</p>
    {delivery.counts.pendingApproval ? <p>{delivery.counts.pendingApproval} awaiting approval</p> : null}
    {delivery.nextDispatchAt ? <p className="card-note">Next dispatch estimate: {displayStamp(delivery.nextDispatchAt, delivery.timezone)}.</p> : null}
    {breakdown ? <>
      {Object.entries(delivery.byCampaign).map(([campaign, counts]) => <p key={campaign} className="card-note">{campaign}: {randomDeliveryCounts(counts)}</p>)}
      {Object.entries(delivery.byPlatform).map(([platform, counts]) => <p key={platform} className="card-note">{platform}: {randomDeliveryCounts(counts)}</p>)}
      {Object.entries(delivery.byAccount).map(([account, counts]) => <p key={account} className="card-note">{account}: {randomDeliveryCounts(counts)}</p>)}
    </> : null}
    <p className="card-note">Saved run times apply when fixed scheduling resumes. Unsent ads are deferred at 22:00, without catch-up.</p>
  </section>;
}
