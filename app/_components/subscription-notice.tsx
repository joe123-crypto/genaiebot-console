import Link from "next/link";
import { workspaceSubscriptionState } from "@/src/domains/subscription.mjs";
import type { Workspace } from "@/src/lib/workspace";
import { SubscriptionExpiry } from "./subscription-expiry";

export function SubscriptionNotice({ workspace, zone }: { workspace: Workspace; zone: string }) {
  const view = workspaceSubscriptionState(workspace);
  if (view.status === "exempt" || view.status === "unmanaged" || view.status === "pending") return null;
  const date = view.endsAt ? new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium", timeStyle: "short", timeZone: zone,
  }).format(new Date(view.endsAt)) : null;
  return <aside className={`subscription-notice ${view.allowed ? "" : "subscription-notice-expired"}`} aria-label="Workspace subscription">
    <span>{view.status === "trial" ? "Free trial" : view.status === "active" ? "Subscription active" : "Subscription required"}
      {date ? <> · {view.record?.paidUntil === view.endsAt ? "Paid through" : view.status === "trial" ? "Trial ends" : "Trial ended"} <time dateTime={view.endsAt!}>{date}</time> ({zone})</> : null}
    </span>
    <Link prefetch={false} href="/subscription">{view.allowed ? "Contact developer to subscribe" : "Arrange subscription"}</Link>
    {view.allowed && view.endsAt ? <SubscriptionExpiry endsAt={view.endsAt} /> : null}
  </aside>;
}
