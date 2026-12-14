// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { request, AccountRequestError } from '@/app/lines/account-request';
import { batchRead, enableLiveBatch } from '@/app/_components/live-batch';
import { useLivePoll } from '@/app/_components/use-live';
import { usePolling } from '@/app/_components/use-polling';
import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';

let stop: (() => void) | undefined;
afterEach(() => { cleanup(); stop?.(); stop = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it('aligns Channels polling with the shell even after requests have different durations', async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-06T00:00:05Z')); stop = enableLiveBatch();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    await new Promise(resolve => setTimeout(resolve, 40));
    const body = JSON.parse(init.body as string);
    return Response.json({ results: body.requests.map((q: { id: string }) => ({ id: q.id, status: 200, data: {} })) });
  });
  vi.stubGlobal('fetch', fetch);
  function Page() {
    usePolling(async () => { await request('/api/accounts'); }, 30_000, true, true);
    useLivePoll(async signal => { await batchRead('status', new URLSearchParams(), signal); });
    return null;
  }
  render(createElement(Page));
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetch.mock.calls[1][1].body as string).requests.map((q: { view: string }) => q.view).sort()).toEqual(['accounts', 'status']);
});

it('shares account and membership reads with other visible-page reads', async () => {
  vi.useFakeTimers(); stop = enableLiveBatch();
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    return Response.json({ results: body.requests.map((q: { id: string; view: string }) => ({ id: q.id, status: 200, data: { view: q.view } })) });
  });
  vi.stubGlobal('fetch', fetch);
  const accounts = request('/api/accounts');
  const membership = request('/api/account-membership');
  const duplicate = batchRead('accounts', new URLSearchParams());
  const status = batchRead('status', new URLSearchParams());
  await vi.advanceTimersByTimeAsync(10);
  expect(await Promise.all([accounts, membership, duplicate, status])).toEqual([
    { view: 'accounts' }, { view: 'lines' }, { view: 'accounts' }, { view: 'status' },
  ]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe('/api/live/batch');
  expect(JSON.parse(fetch.mock.calls[0][1].body as string).requests).toHaveLength(3);
});

it('keeps account mutations and private pairing sessions on their dedicated routes', async () => {
  stop = enableLiveBatch();
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetch);
  await request('/api/accounts', { id: 'sales' });
  await request('/api/accounts/sales/pause', {});
  await request('/api/accounts/link-sessions/private-session');
  expect(fetch.mock.calls.map(call => call[0])).toEqual([
    '/api/accounts', '/api/accounts/sales/pause', '/api/accounts/link-sessions/private-session',
  ]);
});

it('retains account error statuses for refused batched reads', async () => {
  vi.useFakeTimers(); stop = enableLiveBatch();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ results: [{ id: '0', status: 503, error: 'Account controls unavailable.' }] })));
  const result = request('/api/accounts').catch(error => error);
  await vi.advanceTimersByTimeAsync(10);
  const error = await result;
  expect(error).toBeInstanceOf(AccountRequestError);
  if (!(error instanceof AccountRequestError)) throw error;
  expect(error.status).toBe(503);
});
