"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ConsoleShell } from "./console-shell";
import { liveFetch, useLivePoll } from "./use-live";
type NavigationCounts = { campaigns?: number; groupsNeedingReview?: number };
const NavigationCountsContext = createContext<NavigationCounts>({});
export const useNavigationCounts = () => useContext(NavigationCountsContext);

export function LiveShell({ children, operator, homeLayout, campaignsLayout, groupsLayout }: {
  children: ReactNode; operator: { name: string; meta: string }; homeLayout?: boolean; campaignsLayout?: boolean; groupsLayout?: boolean;
}) {
  const [counts, setCounts] = useState<NavigationCounts>({});
  async function read(signal?: AbortSignal) {
    try { const data = await liveFetch<{ campaignTotal: number; groupsNeedingReview: number }>("navigation", new URLSearchParams(), signal);
      if (!signal?.aborted) setCounts({ campaigns: data.campaignTotal, groupsNeedingReview: data.groupsNeedingReview }); }
    catch { /* Preserve known counts; the view reports synchronization failures. */ }
  }
  useEffect(() => { const controller = new AbortController(); void read(controller.signal); return () => controller.abort(); }, []);
  useLivePoll(read);
  return <NavigationCountsContext.Provider value={counts}>
    <ConsoleShell counts={counts} operator={operator} homeLayout={homeLayout} campaignsLayout={campaignsLayout} groupsLayout={groupsLayout}>{children}</ConsoleShell>
  </NavigationCountsContext.Provider>;
}
