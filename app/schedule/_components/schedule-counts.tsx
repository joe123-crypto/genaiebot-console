"use client";
import { WhatsAppMark, FacebookMark, TelegramMark } from "@/app/_components/channel-badge";
import { InfoPopover } from "@/app/_components/info-popover";
import { useEffect, useState } from "react";
import { LiveError, liveFetch, useLivePoll } from "@/app/_components/use-live";
import { useNavigationCounts } from "@/app/_components/live-shell";
import { homeChannelSummaries, currentMetrics, type HomeChannelStatus, type ChannelSummary } from "@/src/domains/home-channel-status";

/** Each source answers for one card, so a failing one leaves the others standing. */
type ClickTotals = { totalClicks: number; todayClicks: number; todayPartial: boolean };
const formatCount = new Intl.NumberFormat();
const CLICK_TOTALS_INTERVAL = 180_000;

/** The numbers beside the overlap card come from independent live sources. */
export function ScheduleCounts({ campaignsToday, channels, mode = "fixed" }: { campaignsToday: number; channels: HomeChannelStatus; mode?: "fixed" | "random" }) {
  const { campaigns } = useNavigationCounts();
  const [clicks, setClicks] = useState<ClickTotals | null>(null);
  /** The status of the last failed read, 0 when it never reached the route. */
  const [clicksFailed, setClicksFailed] = useState<number | null>(null);

  async function load(signal?: AbortSignal) {
    try {
      const totals = await liveFetch<ClickTotals>("campaign-clicks", new URLSearchParams(), signal);
      if (signal?.aborted) return;
      setClicks(totals);
      setClicksFailed(null);
    } catch (error: unknown) {
      if (!signal?.aborted) setClicksFailed(error instanceof LiveError ? error.status : 0);
    }
  }

  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, []);
  useLivePoll(load, true, CLICK_TOTALS_INTERVAL);

  /** Totals are the one read a bot can refuse outright: a companion predating them
   *  rejects the slugless form rather than failing. That is a missing update, not an
   *  outage, and the card says so instead of reading as dead. */
  const needsBot = clicksFailed === 400 || clicksFailed === 404;

  const summaries = homeChannelSummaries(channels);
  const groups = currentMetrics(summaries, "groups");
  const connections = currentMetrics(summaries, "connections");
  const linked = connections.values.reduce((sum, value) => ({ connected: sum.connected + value.connected, total: sum.total + value.total }), { connected: 0, total: 0 });

  const platforms = summaries.filter(summary => !summary.excluded && ((summary.groups.value ?? 0) > 0 || (summary.connections.value?.total ?? 0) > 0));

  return <div className="schedule-counts" role="status">
    <div className="schedule-count schedule-count-groups">
      <div className="stat-label heading-with-info">Groups / chats<InfoPopover label="Group and chat counts"><ChannelBreakdown summaries={summaries} metric="groups" /><p>Known group/chat memberships reported by your accounts, including accounts that are not posting. A group shared by accounts may count more than once. Retained counts marked Last available are excluded from current totals.</p></InfoPopover></div>
      <div className="stat-value">{groups.values.length ? formatCount.format(groups.values.reduce((sum, value) => sum + value, 0)) : "—"}</div>
      <ChannelNote platforms={platforms} text={groups.partial ? "Partial counts" : platforms.length ? `${platforms.length} ${platforms.length === 1 ? "channel" : "channels"}` : "No groups yet"} />
    </div>
    <div className="schedule-count">
      <div className="stat-label heading-with-info">Campaigns<InfoPopover label="Campaign counts">All campaigns, including those without a run today.</InfoPopover></div>
      <div className="stat-value">{campaigns ?? "—"}</div>
      {mode === "fixed" ? <div className="stat-note">{`${campaignsToday} on today's timeline`}</div> : null}
    </div>
    <div className="schedule-count">
      <div className="stat-label heading-with-info">Accounts connected<InfoPopover label="Account connections"><ChannelBreakdown summaries={summaries} metric="connections" /><p>WhatsApp lines use their reported posting state, including pause and recovery status. Facebook and Telegram accounts need both a saved session and a signed-in status. These are the latest reported states, not a guarantee of delivery. Retained values marked Last available are excluded from current totals.</p></InfoPopover></div>
      <div className="stat-value">{connections.values.length ? `${linked.connected} of ${linked.total}` : "—"}</div>
      <ChannelNote platforms={platforms} text={connections.partial ? "Partial status" : linked.total === 0 ? "No accounts yet" : `${platforms.length} ${platforms.length === 1 ? "channel" : "channels"}`} />
    </div>
    <div className="schedule-count">
      <div className="stat-label heading-with-info">Link clicks<InfoPopover label="Link clicks">All-time tracked campaign link clicks. Daily totals can be partial after a bot update.</InfoPopover></div>
      <div className="stat-value">{clicks ? formatCount.format(clicks.totalClicks) : "—"}</div>
      <div className="stat-note">
        <span>{clicksFailed === null ? "All time"
          : clicks ? "All time · last available"
          : needsBot ? "All time · needs the bot update"
          : "All time · unavailable"}</span>{" · "}
        <span>{clicks && clicksFailed !== null
          ? `Last daily count · ${formatCount.format(clicks.todayClicks)}`
          : !clicks && needsBot
            ? "Deploy the companion bot update for click totals."
            : `${clicks ? formatCount.format(clicks.todayClicks) : "—"} today${clicks?.todayPartial ? " (since update)" : ""}`}</span>
      </div>
    </div>
  </div>;
}

function ChannelNote({ platforms, text }: { platforms: ChannelSummary[]; text: string }) {
  return <div className="stat-note channel-count-note">
    {platforms.length ? <span className="channel-count-marks" role="img" aria-label={`Channels: ${platforms.map(platform => platform.label).join(", ")}`}>
      {platforms.map(platform => <span key={platform.channel} title={platform.label}>
        {platform.channel === "whatsapp" ? <WhatsAppMark size={12} /> : platform.channel === "facebook" ? <FacebookMark size={12} /> : <TelegramMark size={12} />}
      </span>)}
    </span> : null}
    <span>{text}</span>
  </div>;
}

/** Details live in the information popover so they never move the timeline. */
function ChannelBreakdown({ summaries, metric }: { summaries: ChannelSummary[]; metric: "groups" | "connections" }) {
  return <dl className="channel-count-breakdown" aria-label={metric === "groups" ? "Groups and chats by channel" : "Connections by channel"}>
    {summaries.map(summary => {
      const reading = summary[metric];
      const value = reading.value;
      const text = summary.excluded ?? (value === null ? reading.health === "loading" ? "Loading…" : "Unavailable"
        : `${typeof value === "number" ? formatCount.format(value) : `${value.connected} of ${value.total}`}${reading.health === "live" ? "" : " · Last available"}`);
      return <div key={summary.channel}><dt>{summary.label}</dt><dd>{text}</dd></div>;
    })}
  </dl>;
}
