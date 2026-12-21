import { requireOperator } from "@/src/lib/auth";
import { mayWrite } from "@/src/lib/workspace-view";
import { noWriteReason } from "@/src/domains/workspace-access";
import { requireBot } from "@/src/lib/workspace";
import Link from "next/link";
import { Shell } from "@/app/_components/shell-wrapper";
import { PageHead } from "@/app/_components/ui";
import { NewCampaignForm } from "@/app/campaigns/_components/new-campaign-form";
import { WRITES_ENABLED } from "@/src/config";
import { getCapabilities, BotUnavailableError } from "@/src/lib/bot-client";
import { canCreateInWorkspace } from "@/src/lib/write-capabilities";
import { campaignRequirements, keyPrefixOf } from "@/src/domains/campaign-create";
import { imageUploadConfigured } from "@/src/lib/campaign-upload";
export const dynamic = "force-dynamic";
export default async function NewCampaignPage() {
  await requireOperator();
  const workspace = await requireBot();
  try {
    const writes = await getCapabilities();
    let gate = canCreateInWorkspace(WRITES_ENABLED, writes, workspace.id);
    if (gate.allowed && !await mayWrite("campaigns", workspace)) gate = { allowed: false, reason: noWriteReason("campaigns") };
    if (gate.allowed && !imageUploadConfigured()) gate = { allowed: false, reason: "Picture upload storage is not configured on the console." };
    return <Shell live contentMaxWidth={1040}><PageHead title="New campaign" subtitle="Create an advert and choose when and where it runs."
      actions={<Link prefetch={false} className="link" href="/campaigns">All campaigns</Link>} />
      <NewCampaignForm groups={[]} paginated gate={gate} keyPrefix={keyPrefixOf(writes)} requirements={campaignRequirements(writes)} />
    </Shell>;
  } catch (error) {
    if (!(error instanceof BotUnavailableError)) throw error;
    return <Shell live contentMaxWidth={1040}><PageHead title="New campaign" subtitle="Create an advert and choose when and where it runs."
      actions={<Link prefetch={false} className="link" href="/campaigns">All campaigns</Link>} />
      <NewCampaignForm groups={[]} paginated gate={{ allowed: false, reason: "Creation is unavailable until campaign data refreshes successfully." }} loadError={error.detail} /></Shell>;
  }
}
