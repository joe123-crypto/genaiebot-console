import type { SyncStatus } from './live-types';

export type ChannelAccountsView<Line> =
  | { availability: 'on'; lines: Line[]; sync?: SyncStatus }
  | { availability: 'off' | 'unsupported'; lines: [] }
  | { availability: 'error'; lines: Line[]; detail: string };

/** Older bots omit freshness; new bots return it with their display index. */
export function channelSync(body: Record<string, unknown>): { sync?: SyncStatus } {
  const sync = body.sync as SyncStatus | undefined;
  return sync && typeof sync.stale === 'boolean' ? { sync } : {};
}
