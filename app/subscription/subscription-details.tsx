import Link from "next/link";
import type { Workspace } from "@/src/lib/workspace";
import { subscriptionContacts, workspaceSubscriptionState } from "@/src/domains/subscription.mjs";
import { PageHead, Section } from "@/app/_components/ui";

export function SubscriptionDetails({ workspace, zone }: {
  workspace: Pick<Workspace, "id" | "subscription" | "subscriptionExempt" | "subscriptionRuntime">; zone: string;
}) {
  const view = workspaceSubscriptionState(workspace);
  const runtime = workspace.subscriptionRuntime;
  const date = view.endsAt ? new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long", timeStyle: "short", timeZone: zone,
  }).format(new Date(view.endsAt)) : null;
  return <>
    <PageHead title={view.allowed ? "Workspace subscription" : "Subscription required"}
      subtitle={view.status === "exempt" ? "This admin-owned workspace is exempt from subscription requirements." : "Arrange payment directly with the developer. Your subscription covers everyone in this workspace."} />
    <div className="subscription-page">
      <Section>
        <h2>{view.status === "exempt" ? "Administrator access" : view.status === "trial" ? "Your seven-day free trial" : view.status === "active" ? "Your subscription is active"
          : view.status === "pending" ? "Your free trial has not started yet" : view.status === "unmanaged" ? "Subscription setup pending" : "Contact the developer to continue"}</h2>
        {date ? <p>{view.record?.paidUntil === view.endsAt ? "Paid through" : view.status === "trial" ? "Free trial ends" : "Trial ended"}{" "}
          <time dateTime={view.endsAt!}>{date}</time> ({zone}).</p> : null}
        {view.status === "pending" ? <p>Your seven-day trial begins when your bot is ready.</p> : null}
        {view.status === "unmanaged" ? <p>The developer is enrolling this workspace. Contact them to arrange your subscription.</p> : null}
        {view.status === "exempt" ? <p>This admin-owned workspace has unlimited subscription access, with no trial or paid-through deadline.</p> : !view.allowed ? <p>{runtime?.state === "suspended" ? "Bot activity is paused." : "Console access is locked. Bot suspension is pending confirmation."}
          {" "}Your campaigns, settings, and linked-account sessions are retained. Contact the developer to arrange payment and reactivate your workspace.</p> :
          <p>After payment is confirmed, the developer will activate or extend your subscription. Sending a message does not activate access.</p>}
        {view.allowed && ["suspended", "resuming", "error"].includes(runtime?.state ?? "") ?
          <p role="status">Workspace access is enabled. Bot restart is pending verification; the next background check will retry if needed.</p> : null}
        <p className="muted">Workspace ID: <code>{workspace.id}</code></p>
      </Section>
      {view.status !== "exempt" ? <Section>
        <h2>Contact developer to subscribe</h2>
        <p>Choose email or WhatsApp. The prepared message includes your workspace ID so the developer can activate the correct workspace.</p>
        <div className="subscription-contacts">
          {subscriptionContacts(workspace.id).map((contact) => <a key={contact.href} href={contact.href}
            {...(contact.href.startsWith("https:") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
            <strong>{contact.label}</strong><span>{contact.detail}</span>
          </a>)}
        </div>
      </Section> : null}
      <p><Link prefetch={false} href="/account" className="link">Account settings and account deletion</Link>
        {view.allowed ? <> · <Link prefetch={false} href="/" className="link">Return to console</Link></> : null}</p>
    </div>
  </>;
}
