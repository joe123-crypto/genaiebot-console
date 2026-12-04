import { ACCOUNT_WRITES_ENABLED, WRITES_ENABLED } from "@/src/config";
import { requireOnboarding } from "@/src/lib/onboarding";
import { OnboardingFrame } from "../_components/onboarding-frame";
import { FirstLineLink } from "../_components/first-line-link";
import { hasBot } from "@/src/lib/workspace";

export const dynamic = "force-dynamic";

export default async function OnboardingWhatsAppPage() {
  const { operator, workspace, steps } = await requireOnboarding("whatsapp");
  const invited = workspace.memberOnboarding !== undefined;
  const linkedAccountIds = invited ? Object.entries(workspace.lines?.linkedBy ?? {})
    .filter(([, owner]) => owner.uid === operator.uid).map(([id]) => id) : undefined;
  return (
    <OnboardingFrame operator={operator} step="whatsapp" steps={steps} title="Connect WhatsApp"
      subtitle="Link the WhatsApp number your bot will post from.">
      {hasBot(workspace) ? <FirstLineLink writesEnabled={ACCOUNT_WRITES_ENABLED} configWrites={WRITES_ENABLED}
        linkedAccountIds={linkedAccountIds} nextHref="/onboarding" />
        : <section className="card card-pad"><p>Your workspace admin needs to create the bot before you can connect WhatsApp. Come back once it is ready.</p></section>}
    </OnboardingFrame>
  );
}
