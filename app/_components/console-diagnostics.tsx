"use client";

import { useEffect, useState } from "react";
import type { BotDiagnostics } from "@/src/lib/bot-diagnostics-types";
import { botDiagnosticsCard } from "./bot-diagnostics";
import { ConsoleStatusCards } from "./console-status";
import { liveFetch, useLivePoll } from "./use-live";

/** One status poll for every console route, independent of navigation counts. */
export function ConsoleDiagnostics() {
  const [data, setData] = useState<BotDiagnostics | null>(null);
  async function read(signal?: AbortSignal) {
    try {
      const next = await liveFetch<BotDiagnostics>("status", new URLSearchParams(), signal);
      if (!signal?.aborted) setData(next);
    } catch { /* Keep the last confirmed diagnostics when a read fails. */ }
  }
  useEffect(() => { const controller = new AbortController(); void read(controller.signal); return () => controller.abort(); }, []);
  useLivePoll(read);
  const card = botDiagnosticsCard(data);
  return <ConsoleStatusCards cards={card ? [card] : []} />;
}
