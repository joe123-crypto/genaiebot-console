"use client";
import type { BotDiagnostics, ChannelResult } from "@/src/lib/bot-diagnostics-types";
import { SummaryWarningCard } from "./summary-warning";
import type { StackCard } from "./card-stack";

function counts(result: ChannelResult) {
  return [result.confirmed ? `${result.confirmed} confirmed` : null,
    result.failed ? `${result.failed} failed` : null,
    result.uncertain ? `${result.uncertain} uncertain` : null,
    result.deferred ? `${result.deferred} deferred` : null,
    result.pendingApproval ? `${result.pendingApproval} awaiting approval` : null].filter(Boolean).join(", ") || "did not complete";
}

export function botDiagnosticsCard(data: BotDiagnostics | null): StackCard | null {
  if (!data) return null;
  const usage = data.firestoreUsage;
  const seen = new Set<string>();
  const failures = (data.recentRuns ?? []).filter(run => {
    const key = JSON.stringify([run.campaign, run.entry]);
    if (seen.has(key)) return false;
    seen.add(key);
    return ["partial", "failed"].includes(run.status) && Date.now() - Date.parse(run.started) < 86_400_000;
  });
  const rows = [
    ...(usage && (usage.warningPercent || usage.incidents?.length) ? [<p key="quota">
      <strong>{usage.incidents?.length ? "Firestore quota incident" : "Firestore read allowance"}</strong>: {usage.estimatedReads.toLocaleString()} estimated bot reads
      {usage.warningPercent ? ` (at least ${usage.warningPercent}% of the daily allowance)` : ""}. {usage.partialDay ? "Partial day. " : ""}These estimates exclude console sign-in reads and some billed operations. <a href={usage.usageUrl} target="_blank" rel="noreferrer">Check project usage</a>.
    </p>] : []),
    ...failures.map(run => <p key={run.id}><strong>{run.campaign}: {run.status === "partial" ? "partially delivered" : "failed"}</strong>.
      {Object.entries(run.channels).map(([name, result]) => <span key={name}> {name}: {counts(result)}.</span>)}
      {run.metadata?.quota === "daily" ? " Firestore’s daily read quota was exhausted." : run.error ? ` ${run.error}` : ""}
      {" "}The next normal slot remains scheduled; uncertain sends are not repeated.</p>),
    ...(data.targetHolds ?? []).map(hold => <p key={`${hold.line}:${hold.group}`}><strong>Facebook destination held</strong>: {hold.group} on {hold.line}. {hold.reason}</p>),
    ...(data.deliveryReviews ?? []).map(review => <p key={`${review.campaignJob}:${review.group}:${review.day}`}><strong>Telegram delivery needs review</strong>: {review.group}, {review.day}. Delivery is uncertain; check the chat before any manual resend.</p>),
    ...(data.whatsappRecovery ?? []).map(line => <p key={`auth:${line.line}`}><strong>{line.line}: WhatsApp login required</strong>. Relink this line from Channels by scanning the QR code with its phone.</p>),
    ...(data.decryption?.unresolved ? [<p key="decryption"><strong>WhatsApp decryption needs review</strong>: {data.decryption.unresolved} message identifiers have no observed recovery yet. {data.decryption.recovered} recovered identifiers were confirmed by later reception.</p>] : []),
  ];
  if (!rows.length) return null;
  return { key: "bot-diagnostics", name: "Bot needs attention", priority: 70,
    render: pager => <SummaryWarningCard heading="Bot needs attention" rows={rows} warning alert pager={pager}
      footer={<p><a href="/channels">Review channel connections</a></p>} /> };
}

export function BotDiagnosticsNotice({ data }: { data: BotDiagnostics | null }) {
  return botDiagnosticsCard(data)?.render(null) ?? null;
}
