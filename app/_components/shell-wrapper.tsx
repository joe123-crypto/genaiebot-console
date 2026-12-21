import { LiveShell } from "./live-shell";
import { TimezoneProvider } from "@/app/_components/timezone-context";
import type { ReactNode } from "react";
import { ConsoleShell } from "@/app/_components/console-shell";
import { attentionItems, needsDecisionCount, type Attention } from "@/src/domains/console";
import { BotUnavailableError, getNavigation, type NavigationPayload } from "@/src/lib/bot-client";
import type { Overview } from "@/src/lib/types";
import { requireOperator } from "@/src/lib/auth";
import { SessionBoundary } from "./session-boundary";
import { displayTimezone } from "@/src/lib/display-timezone";
import { getWorkspace, hasBot } from "@/src/lib/workspace";
import { sidebarMeta } from "@/src/lib/workspace-view";
import { SubscriptionNotice } from "./subscription-notice";

/**
 * Every page renders inside the same frame. The counts and attention card come
 * from the bot, so when it is unreachable the frame still renders and the page
 * itself shows why. A workspace with no bot at all -- someone who skipped
 * onboarding -- asks it nothing, and the attention card says where to start.
 */
export async function Shell({ children, overview, summary, live, homeLayout, campaignsLayout, groupsLayout, contentMaxWidth, registryOnly = false }: {
  children: ReactNode; overview?: Overview; summary?: NavigationPayload; live?: boolean; homeLayout?: boolean; campaignsLayout?: boolean; groupsLayout?: boolean; contentMaxWidth?: number;
  registryOnly?: boolean;
}) {
  const user = await requireOperator();
  const zone = await displayTimezone();
  const workspace = await getWorkspace().catch(() => null);
  const operator = { name: user.name, meta: await sidebarMeta(user.email, workspace) };
  children = <>{workspace ? <SubscriptionNotice workspace={workspace} zone={zone} /> : null}{children}</>;
  if (registryOnly) return <SessionBoundary uid={user.uid}><TimezoneProvider zone={zone}>
    <ConsoleShell counts={{}} operator={operator} contentMaxWidth={contentMaxWidth}>{children}</ConsoleShell>
  </TimezoneProvider></SessionBoundary>;
  if (workspace && !hasBot(workspace)) {
    return <SessionBoundary uid={user.uid}><TimezoneProvider zone={zone}>
      <ConsoleShell counts={{}} attention={[{ label: "No bot yet", detail: "Set it up", href: "/setup" }]} operator={operator}
        homeLayout={homeLayout} campaignsLayout={campaignsLayout} groupsLayout={groupsLayout} contentMaxWidth={contentMaxWidth}>
        {children}
      </ConsoleShell>
    </TimezoneProvider></SessionBoundary>;
  }
  if (live) return <SessionBoundary uid={user.uid}><TimezoneProvider zone={zone}><LiveShell operator={operator} homeLayout={homeLayout} campaignsLayout={campaignsLayout} groupsLayout={groupsLayout} contentMaxWidth={contentMaxWidth}>{children}</LiveShell></TimezoneProvider></SessionBoundary>;
  let counts: { campaigns?: number; groupsNeedingReview?: number } = {};
  let attention: Attention[] = [];
  if (overview) {
    counts = { campaigns: overview.campaignTotal, groupsNeedingReview: needsDecisionCount(overview) };
    attention = attentionItems(overview);
  } else if (summary) {
    counts = { campaigns: summary.campaignTotal, groupsNeedingReview: summary.groupsNeedingReview };
    if (summary.groupsNeedingReview) attention = [{ label: "Groups needing a decision", detail: String(summary.groupsNeedingReview), href: "/groups?status=needs-decision" }];
  } else {
    try {
      const summary = await getNavigation();
      counts = { campaigns: summary.campaignTotal, groupsNeedingReview: summary.groupsNeedingReview };
      if (summary.groupsNeedingReview) attention = [{ label: "Groups needing a decision", detail: String(summary.groupsNeedingReview), href: "/groups?status=needs-decision" }];
    } catch (error) {
      if (!(error instanceof BotUnavailableError)) throw error;
      attention = [{ label: "Cannot reach the bot" }];
    }
  }

  return (
    <SessionBoundary uid={user.uid}><TimezoneProvider zone={zone}>
      <ConsoleShell
        diagnosticsEnabled={Boolean(workspace && hasBot(workspace))}
        counts={counts}
        attention={attention}
        operator={operator}
        homeLayout={homeLayout} campaignsLayout={campaignsLayout} groupsLayout={groupsLayout} contentMaxWidth={contentMaxWidth}
      >
        {children}
      </ConsoleShell>
    </TimezoneProvider></SessionBoundary>
  );
}
