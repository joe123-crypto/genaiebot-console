import type { RandomDelivery } from "@/src/lib/types";

/** Keep the sending clock independent of each operator's display preference. */
export const RANDOM_DELIVERY_WINDOW = "05:00–22:00 Africa/Harare";
export function randomDeliveryActive(delivery?: RandomDelivery) {
  return Boolean(delivery && (delivery.enabled || delivery.effectiveMode === "random"));
}
export function randomDeliveryCounts(counts: Record<string, number>) {
  return `${counts.confirmed ?? 0} confirmed · ${(counts.pending ?? 0) + (counts.claimed ?? 0)} pending · ${counts.deferred ?? 0} deferred · ${(counts.uncertain ?? 0) + (counts.queued ?? 0)} uncertain${counts.pendingApproval ? ` · ${counts.pendingApproval} awaiting approval` : ""}${counts.failed ? ` · ${counts.failed} failed` : ""}`;
}
