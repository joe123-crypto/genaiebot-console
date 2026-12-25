import type { Campaign, RandomDelivery } from "@/src/lib/types";

/** Keep the sending clock independent of each operator's display preference. */
export const RANDOM_DELIVERY_WINDOW = "05:00–22:00 Africa/Harare";
export function randomDeliveryActive(delivery?: RandomDelivery) {
  return Boolean(delivery && (delivery.enabled || delivery.effectiveMode === "random"));
}

export function randomRunnerModeProblem(delivery?: RandomDelivery): string | undefined {
  if (delivery?.status === "pending") return "Wait for the delivery mode change to finish before adding a campaign.";
  if (!delivery?.enabled || delivery.effectiveMode !== "random" || delivery.status !== "ready") return "Random delivery is not active. Refresh before adding a campaign.";
}

/** cronEnabled describes all surviving recurrences, not just today's slots.
 * Pending configuration is ineligible until that flag is confirmed again. */
export function randomRunnerCampaignProblem(campaign: Pick<Campaign, "storeEnabled" | "cronEnabled" | "scheduleStatus" | "scheduleEdit" | "error">): string | undefined {
  if (campaign.storeEnabled === false) return "Campaign switched off. Enable it on its campaign page first.";
  if (campaign.cronEnabled === true) return "Already in runner.";
  if (campaign.scheduleStatus === "pending" || campaign.scheduleEdit?.status === "pending") return "Scheduling changes pending. Wait for confirmation before adding this campaign.";
  if (campaign.error || campaign.storeEnabled !== true || campaign.cronEnabled !== false || campaign.scheduleStatus !== "ready" ||
      campaign.scheduleEdit?.status !== "ready" || !/^[a-f0-9]{64}$/.test(campaign.scheduleEdit.revision)) {
    return "Campaign schedule could not be verified. Refresh and try again.";
  }
}
export function randomDeliveryTotals(counts: Record<string, number>) {
  return {
    confirmed: counts.confirmed ?? 0,
    pending: (counts.pending ?? 0) + (counts.claimed ?? 0),
    deferred: counts.deferred ?? 0,
    uncertain: (counts.uncertain ?? 0) + (counts.queued ?? 0),
    failed: counts.failed ?? 0,
    pendingApproval: counts.pendingApproval ?? 0,
  };
}
export function randomDeliveryCounts(counts: Record<string, number>) {
  const totals = randomDeliveryTotals(counts);
  return `${totals.confirmed} confirmed · ${totals.pending} pending · ${totals.deferred} deferred · ${totals.uncertain} uncertain${totals.pendingApproval ? ` · ${totals.pendingApproval} awaiting approval` : ""}${totals.failed ? ` · ${totals.failed} failed` : ""}`;
}
