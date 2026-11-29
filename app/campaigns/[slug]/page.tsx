import { requireOperator } from "@/src/lib/auth";
import { mayWrite } from "@/src/lib/workspace-view";
import { ReadOnlyNotice } from "@/app/_components/read-only-notice";
import { requireBot } from "@/src/lib/workspace";
import { Shell } from "@/app/_components/shell-wrapper";
import { IndexedCampaignView } from "../_components/indexed-campaign-view";
import { getLiveView } from "@/src/lib/live-client";
import { BotUnavailableError } from "@/src/lib/bot-client";
import { WRITES_ENABLED } from "@/src/config";
import type { CampaignRow, SyncStatus } from "@/src/lib/live-types";
import type { LiveContext } from "@/src/lib/live-types";
import { notFound } from "next/navigation";
export const dynamic = "force-dynamic";
export default async function CampaignPage({ params }: { params: Promise<{ slug: string }> }) {
  await requireOperator();
  const workspace = await requireBot();
  const { slug } = await params;
  let initial: { campaign: CampaignRow | null; context?: LiveContext; sync: SyncStatus } | null = null;
  let initialError: string | undefined;
  try { initial = await getLiveView("campaign", new URLSearchParams({ slug })); }
  catch (error) { if (!(error instanceof BotUnavailableError)) throw error; initialError = error.detail; }
  if (initial?.campaign === null && !initial.sync.stale) notFound();
  const writable = WRITES_ENABLED && await mayWrite("campaigns", workspace);
  return <Shell live><ReadOnlyNotice area="campaigns" />
    <IndexedCampaignView key={slug} slug={slug} initial={initial} initialError={initialError} writable={writable} /></Shell>;
}
