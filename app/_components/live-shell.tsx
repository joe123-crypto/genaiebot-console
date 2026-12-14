"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ConsoleShell } from "./console-shell";
import { liveFetch, useLivePoll } from "./use-live";
import { enableLiveBatch } from "./live-batch";
import { BotDiagnosticsNotice } from "./bot-diagnostics";
import { BotDiagnosticsContext } from "./bot-diagnostics-context";
import type { BotDiagnostics } from "@/src/lib/bot-diagnostics-types";
type NavigationCounts = { campaigns?: number; groupsNeedingReview?: number };
const NavigationCountsContext = createContext<NavigationCounts>({});
export const useNavigationCounts = () => useContext(NavigationCountsContext);

export function LiveShell({ children, operator, homeLayout, campaignsLayout, groupsLayout }: {
  children: ReactNode; operator: { name: string; meta: string }; homeLayout?: boolean; campaignsLayout?: boolean; groupsLayout?: boolean;
}) {
  const [counts, setCounts] = useState<NavigationCounts>({});
  const [diagnostics, setDiagnostics] = useState<BotDiagnostics | null>(null);
  useEffect(enableLiveBatch, []);
  async function read(signal?: AbortSignal) {
    const [navigation, status] = await Promise.allSettled([
      liveFetch<{ campaignTotal: number; groupsNeedingReview: number }>("navigation", new URLSearchParams(), signal),
      liveFetch<BotDiagnostics>("status", new URLSearchParams(), signal),
    ]);
    if (signal?.aborted) return;
    if (navigation.status === "fulfilled") setCounts({ campaigns: navigation.value.campaignTotal, groupsNeedingReview: navigation.value.groupsNeedingReview });
    if (status.status === "fulfilled") setDiagnostics(status.value);
  }
  useEffect(() => { const controller = new AbortController(); void read(controller.signal); return () => controller.abort(); }, []);
  useLivePoll(read);
  return <NavigationCountsContext.Provider value={counts}>
    <BotDiagnosticsContext.Provider value={diagnostics}>
      <ConsoleShell counts={counts} operator={operator} homeLayout={homeLayout} campaignsLayout={campaignsLayout} groupsLayout={groupsLayout}>
        {!homeLayout && <BotDiagnosticsNotice data={diagnostics} />}{children}
      </ConsoleShell>
    </BotDiagnosticsContext.Provider>
  </NavigationCountsContext.Provider>;
}
