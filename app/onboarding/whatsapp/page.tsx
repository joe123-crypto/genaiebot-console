import { ACCOUNT_WRITES_ENABLED, WRITES_ENABLED } from "@/src/config";
import { requireOnboarding } from "@/src/lib/onboarding";
import { OnboardingFrame } from "../_components/onboarding-frame";
import { hasBot } from "@/src/lib/workspace";
import { createHash } from "node:crypto";
import { FirstChannelLink } from "../_components/first-channel-link";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function OnboardingWhatsAppPage() {
  const { operator, workspace, steps } = await requireOnboarding("whatsapp");
  const invited = workspace.memberOnboarding !== undefined;
  const linkedAccountIds = invited ? Object.entries(workspace.lines?.linkedBy ?? {})
    .filter(([, owner]) => owner.uid === operator.uid).map(([id]) => id) : undefined;
  return (
    <OnboardingFrame operator={operator} step="whatsapp" steps={steps} title="Connect a channel"
      subtitle="Choose where your bot will post campaigns. You can add more channels later.">
      {hasBot(workspace) ? <FirstChannelLink writesEnabled={ACCOUNT_WRITES_ENABLED} configWrites={WRITES_ENABLED}
        linkedAccountIds={linkedAccountIds} defaultName={invited ? `default-${createHash("sha256").update(operator.uid).digest("hex").slice(0, 12)}` : "default"} />
        : <section className="card card-pad"><p>Your workspace admin needs to create the bot before you can connect a channel. Come back once it is ready.</p></section>}
    </OnboardingFrame>
  );
}
