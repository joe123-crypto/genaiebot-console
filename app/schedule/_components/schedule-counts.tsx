"use client";
import { InfoPopover } from "@/app/_components/info-popover";
import { useEffect, useState } from "react";
import { LiveError, liveFetch, useLivePoll } from "@/app/_components/use-live";
import { useLineAvailability } from "@/app/_components/use-line-availability";
import { plural } from "@/src/lib/format";
import { lineIds, stoppedLines } from "@/src/domains/line-availability";

/** Each source answers for one card, so a failing one leaves the others standing. */
type ClickTotals = { totalClicks: number; todayClicks: number; todayPartial: boolean };
const formatCount = new Intl.NumberFormat();

/** The numbers beside the overlap card come from independent live sources. */
export function ScheduleCounts({ campaignsToday }: { campaignsToday: number }) {
  /* The line reads live in the shared store, so this card, the Groups table
     and a campaign's assignments cost one gateway call between them -- and all
     three answer the question with the same function. */
  const availability = useLineAvailability();
  const [campaigns, setCampaigns] = useState<number | null>(null);
  const [clicks, setClicks] = useState<ClickTotals | null>(null);
  /** The status of the last failed read, 0 when it never reached the route. */
  const [clicksFailed, setClicksFailed] = useState<number | null>(null);

  async function load(signal?: AbortSignal) {
    const readClicks = liveFetch<ClickTotals>("campaign-clicks", new URLSearchParams(), signal)
      .then(totals => {
        if (signal?.aborted) return;
        setClicks(totals);
        setClicksFailed(null);
      })
      .catch((error: unknown) => {
        if (!signal?.aborted) setClicksFailed(error instanceof LiveError ? error.status : 0);
      });
    const [navigation] = await Promise.allSettled([
      liveFetch<{ campaignTotal: number }>("navigation", new URLSearchParams(), signal),
    ]);
    if (signal?.aborted) return;
    // Known counts survive a failed read; the card shows the last good number.
    if (navigation.status === "fulfilled") setCampaigns(navigation.value.campaignTotal);
    await readClicks;
  }

  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, []);
  useLivePoll(load);

  /** Totals are the one read a bot can refuse outright: a companion predating them
   *  rejects the slugless form rather than failing. That is a missing update, not an
   *  outage, and the card says so instead of reading as dead. */
  const needsBot = clicksFailed === 400 || clicksFailed === 404;

  const summaries = availability.summaries;
  const membership = summaries
    ? { groups: summaries.reduce((total, line) => total + line.groupCount, 0), lines: summaries.length }
    : null;
  /* The `default` a gateway invents for a workspace that has made no lines is
     not a line, and `lineAvailabilities` has already dropped it -- so this
     counts exactly what the Lines page lists. */
  const linked = availability.map.readable
    ? {
      connected: [...availability.map.lines.values()].filter((line) => line.standing === "posting").length,
      total: lineIds(availability.map, summaries).length,
    }
    : null;
  const stopped = stoppedLines(availability.map, summaries);
  /** Exact: every count comes from the lines view, not from a paginated table. */
  const stoppedGroups = stopped.reduce((total, line) => total + (line.groupCount ?? 0), 0);
  const standings = [...new Set(stopped.map(({ line }) => line.label.replace(/…$/, "").toLowerCase()))]
    .map((label) => `${stopped.filter(({ line }) => line.label.replace(/…$/, "").toLowerCase() === label).length} ${label}`)
    .join(" · ");

  return <div className="schedule-counts" role="status">
    <div className="schedule-count schedule-count-groups">
      <div className="stat-label heading-with-info">Groups<InfoPopover label="Group counts">Configured group assignments across your WhatsApp lines. Delivery depends on each line’s connection.</InfoPopover></div>
      <div className="stat-value">{membership ? membership.groups : "—"}</div>
      <div className="stat-note">{membership ? `Across ${plural(membership.lines, "line")}` : "Counting…"}</div>
      {/* The number behind "I have no way of knowing", on the screen that gets
          opened first. Silent when nothing is stopped. */}
      <div className="stat-note" aria-hidden={stoppedGroups === 0 || undefined}>
        {stoppedGroups > 0 ? `${stoppedGroups} on lines that are not posting` : null}
      </div>
    </div>
    <div className="schedule-count">
      <div className="stat-label heading-with-info">Campaigns<InfoPopover label="Campaign counts">All campaigns, including those without a run today.</InfoPopover></div>
      <div className="stat-value">{campaigns ?? "—"}</div>
      <div className="stat-note">{`${campaignsToday} on today's timeline`}</div>
    </div>
    <div className="schedule-count">
      <div className="stat-label">Lines connected</div>
      <div className="stat-value">{linked ? `${linked.connected} of ${linked.total}` : "—"}</div>
      <div className="stat-note">{!linked ? "Status unavailable"
        : linked.total === 0 ? "No lines yet"
        : standings || "WhatsApp linked"}</div>
    </div>
    <div className="schedule-count">
      <div className="stat-label heading-with-info">Link clicks<InfoPopover label="Link clicks">All-time tracked campaign link clicks. Daily totals can be partial after a bot update.</InfoPopover></div>
      <div className="stat-value">{clicks ? formatCount.format(clicks.totalClicks) : "—"}</div>
      <div className="stat-note">
        {clicksFailed === null ? "All time"
          : clicks ? "All time · last available"
          : needsBot ? "All time · needs the bot update"
          : "All time · unavailable"}
      </div>
      <div className="stat-note">
        {clicks && clicksFailed !== null
          ? `Last daily count · ${formatCount.format(clicks.todayClicks)}`
          : !clicks && needsBot
            ? "Deploy the companion bot update for click totals."
            : `${clicks ? formatCount.format(clicks.todayClicks) : "—"} today${clicks?.todayPartial ? " (since update)" : ""}`}
      </div>
    </div>
  </div>;
}
