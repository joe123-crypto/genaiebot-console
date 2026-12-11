// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Group, GroupMetrics } from '@/src/lib/types';
import type { LivePage } from '@/src/lib/live-types';
import { DEFAULT_GROUP_FILTER } from '@/src/domains/group-filter';
import { LiveGroups } from '@/app/groups/_components/live-groups';

vi.mock('@/app/_components/live-page', () => ({
  SyncNotice: () => null,
  useLivePage: (_view: string, initial: LivePage<Group>) => ({ rows: initial.rows ?? [], page: initial, loadMore: vi.fn(), loading: false }),
}));
vi.mock('@/app/_components/use-mobile-layout', () => ({ useMobileLayout: () => false }));
vi.mock('@/app/groups/_components/join-group', () => ({ JoinGroup: () => null }));
vi.mock('@/app/groups/_components/groups-table', () => ({
  GroupsTable: ({ groups }: { groups: Group[] }) => <div>{groups.map(group => <div key={group.jid} data-live-id={group.jid}>
    <span data-testid={`metric-${group.jid}`}>{group.metrics?.dailyMessageCount ?? '—'}</span>
  </div>)}</div>,
}));

const whatsapp = '123@g.us';
const second = '124@g.us';
const telegram = '-100123@telegram';
const facebook = 'shop@facebook';
const sync = { state: 'live' as const, revision: '1', syncedAt: '2026-12-11T12:00:00Z', stale: false };
const observed: GroupMetrics = { dailyMessageCount: 5, coverage: 'complete', memberCount: 12,
  windowStart: '2026-12-10T12:00:00Z', asOf: '2026-12-11T12:00:00Z', memberCountObservedAt: '2026-12-11T12:00:00Z' };
const group = (jid: string): Group => ({ jid, name: jid, source: 'whatsapp', status: 'active', activity: 'normal',
  account: 'default', dailyCapOverride: null, promos: [], pausedPromos: [], weekly: {}, note: null,
  cap: null, replyScore: null, allowedToday: [] });
const page = (ids: string[]): LivePage<Group> => ({ rows: ids.map(group), revision: '1', total: ids.length, sync });
const fetchMock = vi.fn<typeof fetch>();
let current: Viewport;
class Viewport {
  targets: Element[] = [];
  constructor(readonly callback: IntersectionObserverCallback) { current = this; }
  observe(target: Element) { this.targets.push(target); }
  disconnect() { this.targets = []; }
}
async function visible(ids: string[]) {
  await act(async () => {
    current.callback(current.targets.map(target => ({ target, isIntersecting: ids.includes((target as HTMLElement).dataset.liveId!) } as IntersectionObserverEntry)), current as unknown as IntersectionObserver);
  });
}
const requests = () => fetchMock.mock.calls.map(([url]) => new URL(String(url), 'https://console.example').searchParams.get('ids'));
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', Viewport);
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  fetchMock.mockImplementation(async url => {
    const ids = new URL(String(url), 'https://console.example').searchParams.get('ids')!.split(',');
    return Response.json({ rows: ids.map(jid => ({ jid, metrics: observed })), sync });
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

it('requests only visible WhatsApp IDs in mixed viewports and during polling', async () => {
  render(<LiveGroups initial={page([whatsapp, telegram, facebook, second])} filter={DEFAULT_GROUP_FILTER} writable={false} />);
  await visible([telegram, whatsapp, facebook]);
  expect(requests()).toEqual([whatsapp]);
  expect(screen.getByTestId(`metric-${whatsapp}`).textContent).toBe('5');
  expect(screen.getByTestId(`metric-${telegram}`).textContent).toBe('—');
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(requests()).toEqual([whatsapp, whatsapp]);
  await visible([telegram, facebook, second]);
  expect(requests()).toEqual([whatsapp, whatsapp, second]);
  await visible([telegram, facebook]);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(screen.getByTestId(`metric-${whatsapp}`).textContent).toBe('5');
});

it('skips initial and periodic requests for side-channel-only or empty viewports', async () => {
  const view = render(<LiveGroups initial={page([telegram, facebook])} filter={DEFAULT_GROUP_FILTER} writable={false} />);
  await visible([telegram, facebook]);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  view.rerender(<LiveGroups initial={page([])} filter={DEFAULT_GROUP_FILTER} writable={false} />);
  await visible([]);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('retains cached metrics after a failed refresh and aborts reads on cleanup', async () => {
  const view = render(<LiveGroups initial={page([whatsapp, telegram])} filter={DEFAULT_GROUP_FILTER} writable={false} />);
  await visible([whatsapp, telegram]);
  fetchMock.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(screen.getByTestId(`metric-${whatsapp}`).textContent).toBe('5');
  expect(requests()).toEqual([whatsapp, whatsapp]);
  const signal = fetchMock.mock.calls[0][1]?.signal;
  view.unmount();
  expect(signal?.aborted).toBe(true);
});
