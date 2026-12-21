"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ConsoleShell } from "./console-shell";
import { liveFetch, useLivePoll } from "./use-live";
type NavigationCounts = { campaigns?: number; groupsNeedingReview?: number };
const NavigationCountsContext = createContext<NavigationCounts>({});
export const useNavigationCounts = () => useContext(NavigationCountsContext);

export function LiveShell({ children, operator, homeLayout, campaignsLayout, groupsLayout, contentMaxWidth }: {
  children: ReactNode; operator: { name: string; meta: string }; homeLayout?: boolean; campaignsLayout?: boolean; groupsLayout?: boolean; contentMaxWidth?: number;
}) {
  const [counts, setCounts] = useState<NavigationCounts>({});
  async function read(signal?: AbortSignal) {
    try {
      const navigation = await liveFetch<{ campaignTotal: number; groupsNeedingReview: number }>("navigation", new URLSearchParams(), signal);
      if (!signal?.aborted) setCounts({ campaigns: navigation.campaignTotal, groupsNeedingReview: navigation.groupsNeedingReview });
    } catch { /* Preserve counts; each page reports its own read failures. */ }
  }
  useEffect(() => { const controller = new AbortController(); void read(controller.signal); return () => controller.abort(); }, []);
  useLivePoll(read);
  return <NavigationCountsContext.Provider value={counts}>
    <ConsoleShell diagnosticsEnabled counts={counts} operator={operator} homeLayout={homeLayout} campaignsLayout={campaignsLayout} groupsLayout={groupsLayout} contentMaxWidth={contentMaxWidth}>
      {children}
    </ConsoleShell>
  </NavigationCountsContext.Provider>;
}
