import type { LineAvailabilityState, ReadHealth } from "@/app/_components/use-line-availability";
import { lineIds } from "./line-availability";
import type { GroupChannel } from "./group-id";
import { isFacebookLine, isTelegramLine } from "./group-id";

export type ChannelAccount = { line: string; name: string; groupCount: number; hasSession: boolean; signedIn: boolean };
export type ChannelReading = {
  health: ReadHealth;
  availability: "on" | "off" | "unsupported" | null;
  lines: ChannelAccount[];
};
export const EMPTY_CHANNEL: ChannelReading = { health: "loading", availability: null, lines: [] };
export type HomeChannelStatus = {
  whatsapp: LineAvailabilityState;
  facebook: ChannelReading;
  telegram: ChannelReading;
};
export type ChannelMetric<T> = { value: T | null; health: ReadHealth };
export type ConnectionCount = { connected: number; total: number };
export type ChannelSummary = {
  channel: GroupChannel;
  label: string;
  excluded?: "Not enabled" | "Bot update required";
  groups: ChannelMetric<number>;
  connections: ChannelMetric<ConnectionCount>;
};

function sideSummary(channel: "facebook" | "telegram", reading: ChannelReading): ChannelSummary {
  const known = reading.availability === "on";
  return {
    channel, label: channel === "facebook" ? "Facebook" : "Telegram",
    excluded: reading.availability === "off" ? "Not enabled" : reading.availability === "unsupported" ? "Bot update required" : undefined,
    groups: { health: reading.health, value: known ? reading.lines.reduce((sum, line) => sum + line.groupCount, 0) : null },
    connections: { health: reading.health, value: known ? {
      connected: reading.lines.filter(line => line.hasSession && line.signedIn).length,
      total: reading.lines.length,
    } : null },
  };
}

export function homeChannelSummaries(status: HomeChannelStatus): ChannelSummary[] {
  const { accountsHealth, summariesHealth } = status.whatsapp;
  const whatsappId = (id: string) => !isFacebookLine(id) && !isTelegramLine(id);
  const summaries = status.whatsapp.summaries?.filter(line => whatsappId(line.id)) ?? null;
  const map = { ...status.whatsapp.map, lines: new Map([...status.whatsapp.map.lines].filter(([id]) => whatsappId(id))) };
  const ids = lineIds(map, summaries);
  // An unreported/unknown account cannot prove a connection count, even after a successful read.
  const connectionKnown = map.readable && summaries !== null && ids.every(id => {
    const line = map.lines.get(id);
    return line && line.standing !== "unknown";
  });
  const connectionsHealth = accountsHealth === "live" && summariesHealth === "live" ? "live"
    : accountsHealth === "loading" || summariesHealth === "loading" ? "loading" : "stale";
  return [{
    channel: "whatsapp", label: "WhatsApp",
    groups: { health: summariesHealth, value: summaries ? summaries.reduce((sum, line) => sum + line.groupCount, 0) : null },
    connections: { health: connectionsHealth, value: connectionKnown ? {
      connected: [...map.lines.values()].filter(line => line.standing === "posting").length, total: ids.length,
    } : null },
  }, sideSummary("facebook", status.facebook), sideSummary("telegram", status.telegram)];
}

export function currentMetrics<K extends "groups" | "connections">(summaries: ChannelSummary[], metric: K) {
  const included = summaries.filter(summary => !summary.excluded);
  return {
    values: included.flatMap(summary => {
      const reading = summary[metric];
      return reading.health === "live" && reading.value !== null ? [reading.value as NonNullable<ChannelSummary[K]["value"]>] : [];
    }),
    partial: included.some(summary => summary[metric].health !== "live" || summary[metric].value === null),
  };
}
