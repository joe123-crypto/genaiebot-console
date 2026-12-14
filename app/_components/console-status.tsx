"use client";

import { createContext, useContext, useId, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { StackCard } from "./card-stack";
import { FloatingConsoleStatus } from "./floating-console-status";
import { SummaryWarningCard } from "./summary-warning";
import { ConsoleDiagnostics } from "./console-diagnostics";
import { enableLiveBatch } from "./live-batch";

const EMPTY: StackCard[] = [];

/** Only the deck subscribes: publishing fresh React content cannot rerender its publisher. */
function createStatusStore() {
  const sources = new Map<string, StackCard[]>();
  const listeners = new Set<() => void>();
  let snapshot = EMPTY;
  const publish = () => {
    snapshot = [...sources.entries()].flatMap(([source, cards]) => cards.map(card => ({ ...card, key: `${source}:${card.key}` })))
      .sort((a, b) => (b.priority ?? 60) - (a.priority ?? 60));
    listeners.forEach(listener => listener());
  };
  return {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => snapshot,
    set: (source: string, cards: StackCard[]) => {
      if (!cards.length && !sources.has(source)) return;
      if (cards.length) sources.set(source, cards); else sources.delete(source);
      publish();
    },
    remove: (source: string) => { if (sources.delete(source)) publish(); },
  };
}

const StatusContext = createContext<ReturnType<typeof createStatusStore> | null>(null);

function useStatusCards(cards: StackCard[]) {
  const store = useContext(StatusContext);
  const source = useId();
  useLayoutEffect(() => { store?.set(source, cards); });
  useLayoutEffect(() => () => store?.remove(source), [store, source]);
  return store;
}

export function ConsoleStatusOutlet({ home = false }: { home?: boolean }) {
  const store = useContext(StatusContext)!;
  const cards = useSyncExternalStore(store.subscribe, store.snapshot, () => EMPTY);
  return <FloatingConsoleStatus cards={cards} home={home} />;
}

export function ConsoleStatusProvider({ children, diagnosticsEnabled = false }: {
  children: ReactNode; diagnosticsEnabled?: boolean;
}) {
  const [store] = useState(createStatusStore);
  // Enable batching before any page's passive fetching effects run.
  useLayoutEffect(enableLiveBatch, []);
  return <StatusContext value={store}>
    {children}
    {diagnosticsEnabled ? <ConsoleDiagnostics /> : null}
  </StatusContext>;
}

/** Publishes an existing deck, including Home's schedule feedback, without a layout box. */
export function ConsoleStatusCards({ cards }: { cards: StackCard[] }) {
  const store = useStatusCards(cards);
  // Also supports isolated schedule previews outside the console shell.
  return store ? null : <FloatingConsoleStatus cards={cards} home />;
}

/** A page-level message. Outside the console (e.g. onboarding), it stays local. */
export function PageNotice({ id = "notice", heading, children, actions, tone = "warning", priority }: {
  id?: string; heading: string; children: ReactNode; actions?: ReactNode;
  tone?: "warning" | "error" | "neutral" | "success"; priority?: number;
}) {
  const cards: StackCard[] = [{ key: id, name: heading, priority: priority ?? (tone === "error" ? 100 : tone === "warning" ? 60 : tone === "success" ? 20 : 40),
    render: pager => <SummaryWarningCard heading={heading} rows={[children]} footer={actions} pager={pager}
      warning={tone === "warning"} alert={tone === "error"} tone={tone === "neutral" || tone === "success" ? tone : undefined} /> }];
  const store = useStatusCards(cards);
  return store ? null : <div role={tone === "error" ? "alert" : "status"}>{children}{actions}</div>;
}
