export type ChannelResult = {
  confirmed?: number; failed?: number; uncertain?: number; deferred?: number;
  pendingApproval?: number; skipped?: number; capped?: number; exitCode?: number;
};
export type DeliveryRun = {
  id: string; campaign: string; entry: string; started: string; finished: string | null;
  status: "running" | "complete" | "partial" | "failed" | "skipped";
  channels: Record<string, ChannelResult>; error?: string | null;
  metadata?: import("./bot-error-metadata").BotErrorMetadata;
};
export type BotDiagnostics = {
  firestoreUsage?: {
    estimated: boolean; estimatedReads: number; dailyLimit: number; warningPercent: number | null;
    day: string; timezone: string; nextResetAt: string; coverage: string; usageUrl: string; partialDay?: boolean;
    incidents: { quota: string; first_at: number; last_at: number; occurrences: number; retry_at: number }[];
  };
  recentRuns?: DeliveryRun[];
  targetHolds?: { line: string; group: string; reason: string; heldAt: number }[];
  deliveryReviews?: { campaignJob: string; channel: string; group: string; day: string; outcome: "uncertain" }[];
  whatsappRecovery?: { line: string; state: "auth_required"; action: "link" }[];
  decryption?: { unresolved: number; recovered: number };
};
