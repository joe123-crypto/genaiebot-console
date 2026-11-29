import { requireOperator } from "@/src/lib/auth";
import { mayWrite } from "@/src/lib/workspace-view";
import { ReadOnlyNotice } from "@/app/_components/read-only-notice";
import { hasBot, requireWorkspace } from "@/src/lib/workspace";
import { NoBotYet } from "@/app/_components/no-bot-yet";
import Link from "next/link";
import { Shell } from "@/app/_components/shell-wrapper";
import { PageHead } from "@/app/_components/ui";
import { LiveCampaigns } from "./_components/live-campaigns";
import { getLiveView } from "@/src/lib/live-client";
import { BotUnavailableError } from "@/src/lib/bot-client";
import { parseCampaignFilter, campaignFilterQuery } from "@/src/domains/campaign-filter";
import { WRITES_ENABLED } from "@/src/config";
import type { CampaignRow, LivePage } from "@/src/lib/live-types";
export const dynamic = "force-dynamic";
export default async function CampaignsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireOperator();
  const workspace = await requireWorkspace();
  if (!hasBot(workspace)) return <Shell campaignsLayout><PageHead title="Campaigns" />
    <NoBotYet title="No campaigns yet">Your bot posts your campaigns to your WhatsApp groups. Create it first, then make a
      campaign here.</NoBotYet></Shell>;
  const filter = parseCampaignFilter(await searchParams);
  let initial: LivePage<CampaignRow> | null = null;
  let initialError: string | undefined;
  try { initial = await getLiveView("campaigns", campaignFilterQuery(filter)); }
  catch (error) { if (!(error instanceof BotUnavailableError)) throw error; initialError = error.detail; }
  const mayChange = await mayWrite("campaigns", workspace);
  return <Shell live campaignsLayout><PageHead title="Campaigns" actions={mayChange
    ? <Link prefetch={false} className="btn btn-primary" href="/campaigns/new">New campaign</Link> : undefined} />
    <ReadOnlyNotice area="campaigns" />
    <LiveCampaigns initial={initial} initialError={initialError} filter={filter} writable={WRITES_ENABLED && mayChange} /></Shell>;
}
