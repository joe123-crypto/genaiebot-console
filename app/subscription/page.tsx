import { requireOperator } from "@/src/lib/auth";
import { requireWorkspace } from "@/src/lib/workspace";
import { displayTimezone } from "@/src/lib/display-timezone";
import { Shell } from "@/app/_components/shell-wrapper";
import { SubscriptionDetails } from "./subscription-details";

export const dynamic = "force-dynamic";

export default async function SubscriptionPage() {
  await requireOperator();
  const workspace = await requireWorkspace({ allowExpired: true });
  const zone = await displayTimezone();
  return <Shell registryOnly contentMaxWidth={760}><SubscriptionDetails workspace={workspace} zone={zone} /></Shell>;
}
