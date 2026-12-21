import { createRoot } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { ConsoleShell } from "@/app/_components/console-shell";
import { SubscriptionNotice } from "@/app/_components/subscription-notice";
import { SubscriptionDetails } from "@/app/subscription/subscription-details";
import { DAY_MS, grantSubscription, pendingSubscription, startTrial } from "@/src/domains/subscription.mjs";
import "@/app/globals.css";

const kind = new URLSearchParams(window.location.search).get("state") ?? "trial";
const now = Date.now();
const subscription = kind === "pending" ? pendingSubscription() : kind === "active"
  ? grantSubscription(startTrial(undefined, now - 8 * DAY_MS), 30, now)
  : startTrial(undefined, kind === "expired" ? now - 8 * DAY_MS : now);
const workspace = { id: "workspace-trial-demo", ownerUid: "fixture", name: "Demo workspace", onboarding: "done" as const,
  bot: { baseUrl: "https://unused.invalid" }, subscription, subscriptionRuntime: { state: kind === "expired" ? "suspended" : "running" } };
const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {}, hmrRefresh() {} };

createRoot(document.getElementById("root")!).render(
  <AppRouterContext.Provider value={router}><PathnameContext.Provider value="/subscription">
    <ConsoleShell contentMaxWidth={760} counts={{}} operator={{ name: "Test Operator", meta: "Workspace owner" }}>
      <SubscriptionNotice workspace={workspace} zone="Africa/Algiers" />
      <SubscriptionDetails workspace={workspace} zone="Africa/Algiers" />
    </ConsoleShell>
  </PathnameContext.Provider></AppRouterContext.Provider>,
);
