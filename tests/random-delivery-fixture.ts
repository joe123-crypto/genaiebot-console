import type { RandomDelivery, WriteCapabilities } from "@/src/lib/types";
export const randomDelivery: RandomDelivery = { enabled: true, revision: "a".repeat(32), effectiveMode: "random", status: "ready",
  timezone: "Africa/Harare", windowStart: "05:00", windowEnd: "22:00", destinationGapMinutes: 30,
  nextDispatchAt: "2026-12-24T10:30:00Z", counts: { confirmed: 3, pending: 4, deferred: 1, uncertain: 1 },
  byCampaign: { demo: { confirmed: 3, pending: 4 } }, byPlatform: { whatsapp: { confirmed: 2 }, telegram: { confirmed: 1 } },
  byAccount: { "whatsapp:default": { confirmed: 2 } } };
export const randomWrites: WriteCapabilities = { enabled: true, affectsProduction: true, fields: { settings: ["random_delivery_enabled"] }, delete: [],
  randomDelivery: { version: 1, edit: true, channels: ["whatsapp", "facebook", "telegram"] } };

export const workloadDelivery: RandomDelivery = {
  ...randomDelivery,
  balance: { enabled: false, revision: "initial", active: false },
  counts: { confirmed: 4, pending: 2, claimed: 1, failed: 1, deferred: 1, pendingApproval: 1, queued: 1, uncertain: 1, cancelled: 2, skipped: 3 },
  byAccount: {
    "whatsapp:a": { confirmed: 2, claimed: 1, pending: 1, failed: 1, cancelled: 2 },
    "whatsapp:b": { confirmed: 2, pending: 1, deferred: 1, skipped: 3 },
    "telegram:a": { pendingApproval: 1, queued: 1, uncertain: 1 },
  },
  workload: {
    "whatsapp:a": { assigned: 5, available: true },
    "whatsapp:b": { assigned: 4, available: false },
    "telegram:a": { assigned: 3, available: null },
  },
};
export const workloadWrites: WriteCapabilities = {
  ...randomWrites, fields: { settings: ["random_delivery_enabled", "random_delivery_balance_enabled"] },
  randomDelivery: { ...randomWrites.randomDelivery!, balance: true },
};
