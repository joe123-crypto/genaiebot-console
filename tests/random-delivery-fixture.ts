import type { RandomDelivery, WriteCapabilities } from "@/src/lib/types";
export const randomDelivery: RandomDelivery = { enabled: true, revision: "a".repeat(32), effectiveMode: "random", status: "ready",
  timezone: "Africa/Harare", windowStart: "05:00", windowEnd: "22:00", destinationGapMinutes: 30,
  nextDispatchAt: "2026-12-24T10:30:00Z", counts: { confirmed: 3, pending: 4, deferred: 1, uncertain: 1 },
  byCampaign: { demo: { confirmed: 3, pending: 4 } }, byPlatform: { whatsapp: { confirmed: 2 }, telegram: { confirmed: 1 } },
  byAccount: { "whatsapp:default": { confirmed: 2 } } };
export const randomWrites: WriteCapabilities = { enabled: true, affectsProduction: true, fields: { settings: ["random_delivery_enabled"] }, delete: [],
  randomDelivery: { version: 1, edit: true, channels: ["whatsapp", "facebook", "telegram"] } };
