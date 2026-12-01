"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { GroupsTable, type GroupEditing } from "./groups-table";
import { useDisplayTimezone } from "@/app/_components/timezone-context";
import { DiscoveredGroups } from "./discovered-groups";
import { DEFAULT_GROUP_FILTER, groupFilterQuery, type GroupFilter } from "@/src/domains/group-filter";
import { GROUP_EDIT_FIELDS } from "@/src/domains/group-edit";
import { canAct, canDelete, canWrite } from "@/src/lib/write-capabilities";
import type { DiscoveredGroup, Group, GroupMetrics } from "@/src/lib/types";
import type { LiveMetrics, LivePage } from "@/src/lib/live-types";
import { SyncNotice, useLivePage } from "@/app/_components/live-page";
import { liveFetch, LoadMore, useDebounced, useLivePoll, useVisibleIds } from "@/app/_components/use-live";
import { useMobileLayout } from "@/app/_components/use-mobile-layout";
import { useLineAvailability } from "@/app/_components/use-line-availability";
import { StoppedLinesNotice } from "@/app/_components/line-notice";

export function LiveGroups({ initial, initialError, filter: initialFilter, writable }: {
  initial: LivePage<Group> | null; initialError?: string; filter: GroupFilter; writable: boolean;
}) {
  const displayZone = useDisplayTimezone();
  const availability = useLineAvailability();
  /* Component state, deliberately not in the URL: GROUP_FILTER_KEYS are sent
     to the bot, whose index holds no line state, so a shared link carrying
     this would show a different table than it promised. */
  const [showHidden, setShowHidden] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const groupsScroll = useRef<HTMLDivElement>(null);
  const discoveryScroll = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState(initialFilter);
  const q = useDebounced(filter.q, 300);
  const query = groupFilterQuery({ ...filter, q }).toString();
  /* The table is laid out at full height on a phone and the page scrolls, so a
     refresh there anchors against the window. The unassigned panel is an
     overlay with its own height at every width, so it keeps its scroller. */
  const groupsScroller = useMobileLayout() ? undefined : groupsScroll;
  const groups = useLivePage("groups", initial, query, row => row.jid, groupsScroll, initialError, groupsScroller);
  const discovery = useLivePage<DiscoveredGroup>("discoveries", null, "", row => row.jid, discoveryScroll, undefined, discoveryScroll);
  const ids = useVisibleIds(root, [...groups.rows, ...discovery.rows].map(row => row.jid).join(","));
  const [metrics, setMetrics] = useState<Record<string, GroupMetrics>>({});
  const idsKey = ids.sort().join(",");
  const readMetrics = useCallback(async (signal?: AbortSignal) => {
    if (!idsKey) return;
    try {
      const data = await liveFetch<LiveMetrics>("metrics", new URLSearchParams({ ids: idsKey }), signal);
      if (!signal?.aborted) setMetrics(previous => ({ ...previous, ...Object.fromEntries(data.rows.map(row => [row.jid, row.metrics])) }));
    } catch { /* Keep the last observation, including its timestamp. */ }
  }, [idsKey]);
  useEffect(() => { const controller = new AbortController(); void readMetrics(controller.signal); return () => controller.abort(); }, [readMetrics]);
  useLivePoll(readMetrics);
  const context = groups.page?.context;
  const accepted = new Set(context?.writes?.fields.groups ?? []);
  const editing: GroupEditing = {
    edit: canWrite(writable, context?.writes, "groups"), delete: canDelete(writable, context?.writes, "groups"),
    editableFields: GROUP_EDIT_FIELDS.filter(field => accepted.has(field)),
    leave: canAct(writable, context?.actions, "leaveGroup"), clearRecords: canAct(writable, context?.actions, "clearRecords"),
    lines: context?.accounts.map(line => line.id) ?? [], tiers: groups.page?.facets?.tiers ?? ["busy", "normal", "quiet"],
  };
  return <div ref={root} className="live-groups">
    <StoppedLinesNotice state={availability} onShowHidden={showHidden ? undefined : () => setShowHidden(true)} />
    <SyncNotice sync={groups.page?.sync} error={groups.error} />
    <SyncNotice sync={discovery.page?.sync} error={discovery.error} />
    <DiscoveredGroups scrollRef={discoveryScroll}
      pagination={<LoadMore next={discovery.page?.nextCursor} loading={discovery.loading} load={discovery.loadMore} />} groups={discovery.rows.map(row => ({ ...row, metrics: metrics[row.jid] ?? row.metrics }))}
      zone={displayZone} discovery={discovery.page?.discovery} total={discovery.page?.total} lines={availability.map}
      addGate={writable ? canWrite(writable, context?.writes, "groups", "name", "source", "status", "promos", "daily_cap") : undefined}
      removeGate={writable ? canAct(writable, context?.actions, "removeDiscovery") : undefined} />
    <GroupsTable scrollRef={groupsScroll}
      pagination={<LoadMore next={groups.page?.nextCursor} loading={groups.loading} load={groups.loadMore} />} groups={groups.rows.map(row => ({ ...row, metrics: metrics[row.jid] ?? row.metrics }))}
      disabledPromos={groups.page?.disabledPromos ?? []} rotates={context?.capSettings?.rotation ?? true}
      writesEnabled={writable} editing={editing} lines={availability.map}
      showHidden={showHidden} onShowHidden={() => setShowHidden(true)}
      campaigns={groups.page?.facets?.campaigns ?? []} campaignGate={canWrite(writable, context?.writes, "groups", "promos")}
      removeGate={canWrite(writable, context?.writes, "groups", "promos", "paused_promos", "weekly")}
      scheduleGate={canWrite(writable, context?.writes, "groups", "promos", "weekly")}
      initialFilter={initialFilter ?? DEFAULT_GROUP_FILTER} remote={{ onFilter: setFilter, total: groups.page?.total ?? 0,
        lines: groups.page?.facets?.lines ?? [], campaigns: groups.page?.facets?.campaigns ?? [], tiers: editing.tiers }} />
  </div>;
}
