// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhatsAppAccount } from '@/src/lib/account-types';

const { createLine } = vi.hoisted(() => ({ createLine: vi.fn() }));
vi.mock('@/app/lines/actions', () => ({ createLineAction: createLine }));
const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

import { FirstLineLink } from '@/app/onboarding/_components/first-line-link';

/** The wizard's WhatsApp step, against the same account API as the Lines page. */

const WRITES = {
  enabled: true, affectsProduction: true, delete: ['groups'],
  fields: { lines: ['number'], settings: ['contact_account'], groups: [], campaigns: [] },
  lineCreation: { create: true },
};
const invented = (overrides: Partial<WhatsAppAccount> = {}): WhatsAppAccount => ({
  id: 'default', number: null, enabled: true, linked: false, running: false, connected: false,
  repliesEnabled: true, configured: false, startBlockedReason: null, hasError: false,
  pairingSessionId: null, ...overrides,
});
const SESSION = '12345678-1234-1234-1234-123456789abc';
let accounts: WhatsAppAccount[];
let posts: Array<{ url: string; body: string }>;
let scanned: boolean;
let expired: boolean;
let pairingAccountId: string;

async function settle() { await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); }); }
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms); }); }
const step = (props: Record<string, unknown> = {}) =>
  render(createElement(FirstLineLink, { writesEnabled: true, configWrites: true, nextHref: '/onboarding/campaign', ...props }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-26T00:00:00Z'));
  accounts = [invented({ configured: true })]; posts = []; scanned = false; expired = false; pairingAccountId = 'default';
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    if (init.method === 'POST') {
      posts.push({ url, body: String(init.body ?? '') });
      pairingAccountId = url === '/api/accounts' ? JSON.parse(String(init.body)).id : url.split('/')[3];
      const pending = invented({ id: pairingAccountId, configured: true, pairingSessionId: SESSION });
      accounts = [...accounts.filter((account) => account.id !== pairingAccountId && account.configured !== false), pending];
      return new Response(JSON.stringify({ id: SESSION, accountId: pairingAccountId, state: 'waiting', qrDataUrl: 'data:image/png;base64,YQ==', expiresAt: '2026-11-26T00:02:00Z' }), { status: 200 });
    }
    if (url.includes('/link-sessions/')) {
      if (scanned) accounts = accounts.map((a) => a.id === pairingAccountId ? ({ ...a, linked: true, connected: true, number: '+263785632943', pairingSessionId: null }) : a);
      const state = scanned ? 'connected' : expired ? 'expired' : 'waiting';
      return new Response(JSON.stringify({ id: SESSION, accountId: pairingAccountId, state, qrDataUrl: state === 'waiting' ? 'data:image/png;base64,YQ==' : null, expiresAt: '2026-11-26T00:02:00Z' }), { status: 200 });
    }
    const data = url === '/api/account-membership' ? { lines: [], writes: WRITES } : { observedAt: '2026-11-26T00:00:00Z', accounts };
    return new Response(JSON.stringify(data), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); createLine.mockReset(); replace.mockReset(); });

describe('the onboarding WhatsApp step', () => {
  it('opens an empty line and shows its QR code without a click, then configures it once scanned', async () => {
    createLine.mockResolvedValue({ ok: true });
    step(); await settle();
    expect(posts).toEqual([{ url: '/api/accounts/default/link', body: '{}' }]);
    expect(screen.getByAltText('WhatsApp pairing QR code')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /QR code/ })).toBeNull();
    scanned = true;
    await advance(2000); await settle();
    expect(createLine.mock.calls).toEqual([['default']]);
    expect(screen.getByText(/WhatsApp is connected/)).toBeTruthy();
    expect(screen.getByText('+263785632943')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Continue' })).toBeNull();
    expect(screen.getByText(/Taking you to the next step/)).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
    await advance(1500);
    expect(replace).toHaveBeenCalledWith('/onboarding/campaign');
  });

  it('waits for the line to be configured before moving on', async () => {
    let finish: (value: { ok: true }) => void = () => {};
    createLine.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    step(); await settle();
    scanned = true;
    await advance(2000); await settle();
    expect(screen.getByText(/Adding the line to your bot's configuration/)).toBeTruthy();
    await advance(5000);
    expect(replace).not.toHaveBeenCalled();
    finish({ ok: true }); await settle();
    await advance(1500);
    expect(replace).toHaveBeenCalledWith('/onboarding/campaign');
  });

  it('relinks a real first line that lost its login instead of making another', async () => {
    accounts = [invented({ configured: true })];
    step(); await settle();
    expect(posts).toEqual([{ url: '/api/accounts/default/link', body: '{}' }]);
  });

  it('moves straight on when a line is already connected', async () => {
    accounts = [invented({ configured: true, linked: true, connected: true, running: true, number: '+263700000000' })];
    step(); await settle();
    expect(screen.getByText(/WhatsApp is connected/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show QR code' })).toBeNull();
    expect(posts).toEqual([]);
    await advance(1500);
    expect(replace).toHaveBeenCalledWith('/onboarding/campaign');
  });

  it('holds the QR code\'s place while it is fetched, so nothing jumps when it arrives', async () => {
    step();
    expect(screen.getByText('Getting WhatsApp ready')).toBeTruthy();
    expect(screen.queryByText('Preparing your QR code…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show QR code' })).toBeNull();
    await settle();
    expect(screen.queryByText('Preparing your QR code…')).toBeNull();
    expect(screen.getByAltText('WhatsApp pairing QR code')).toBeTruthy();
  });

  it('recovers from startup failures before automatically creating the first line', async () => {
    accounts = [invented()];
    createLine.mockResolvedValue({ ok: true });
    const fetch = vi.mocked(globalThis.fetch);
    fetch.mockResolvedValueOnce(Response.json({ error: 'Gateway connection timed out.' }, { status: 503 }));
    step({ autoCreateFirstLine: true }); await settle();
    expect(screen.getByText('Getting WhatsApp ready')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry connection' })).toBeTruthy();
    expect(screen.queryByLabelText('Line name')).toBeNull();
    expect(posts).toEqual([]);

    await advance(5000); await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(posts).toEqual([{ url: '/api/accounts', body: '{"id":"default"}' }]);
    expect(screen.getByAltText('WhatsApp pairing QR code')).toBeTruthy();
    scanned = true;
    await advance(2000); await settle();
    expect(createLine).toHaveBeenCalledExactlyOnceWith('default');
    await advance(1500);
    expect(replace).toHaveBeenCalledWith('/onboarding/campaign');
  });

  it('keeps a failed automatic first-line request retryable without repeated mutations', async () => {
    accounts = [invented()];
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => init?.method === 'POST'
      ? Response.json({ error: 'Gateway operation could not be confirmed.' }, { status: 504 })
      : original(input, init));
    step({ autoCreateFirstLine: true }); await settle();
    expect(screen.getByRole('alert').textContent).toContain('Gateway operation could not be confirmed.');
    expect(screen.queryByLabelText('Line name')).toBeNull();
    expect(screen.getByRole('button', { name: 'Generate QR code' })).toBeTruthy();
    await advance(10000); await settle();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);

    vi.mocked(fetch).mockImplementation(original);
    fireEvent.click(screen.getByRole('button', { name: 'Generate QR code' })); await settle();
    expect(posts).toEqual([{ url: '/api/accounts', body: '{"id":"default"}' }]);
    expect(screen.getByAltText('WhatsApp pairing QR code')).toBeTruthy();
  });

  it('resumes a pairing created before a request timed out instead of starting another', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await original(input, init);
      return init?.method === 'POST'
        ? Response.json({ error: 'Gateway operation could not be confirmed.' }, { status: 504 }) : response;
    });
    step(); await settle();
    await advance(5000); await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Generate QR code' })); await settle();
    expect(posts).toHaveLength(1);
    expect(screen.getByAltText('WhatsApp pairing QR code')).toBeTruthy();
  });

  it.each([
    { linked: null }, { linked: true }, { pairingBy: 'A teammate' },
    { deletionPending: true }, { startBlockedReason: 'WhatsApp is disabled' },
  ])('does not auto-create over an unavailable implicit slot: %j', async (overrides) => {
    accounts = [invented(overrides)];
    step({ autoCreateFirstLine: true }); await settle();
    expect(posts).toEqual([]);
  });

  it('keeps the line-name choice for invitees even when automatic first-line creation is enabled', async () => {
    accounts = [invented()];
    step({ autoCreateFirstLine: true, linkedAccountIds: [] }); await settle();
    expect(screen.getByLabelText('Line name')).toBeTruthy();
    expect(posts).toEqual([]);
  });

  it('creates an invitee\'s initial account without a name field or replacing a teammate\'s line', async () => {
    accounts = [invented({ configured: true, connected: true, linked: true })];
    step({ autoCreateFirstLine: true, initialAccountName: 'default-invitee', linkedAccountIds: [] }); await settle();
    expect(screen.queryByLabelText('Line name')).toBeNull();
    expect(posts).toEqual([{ url: '/api/accounts', body: '{"id":"default-invitee"}' }]);
    expect(screen.getByAltText('WhatsApp pairing QR code')).toBeTruthy();
  });

  it('creates default when the bot reports no accounts at all', async () => {
    accounts = [];
    step({ autoCreateFirstLine: true }); await settle();
    expect(screen.queryByLabelText('Line name')).toBeNull();
    expect(posts).toEqual([{ url: '/api/accounts', body: '{"id":"default"}' }]);
  });

  it('asks for a new code by click once one expires, rather than making them unattended', async () => {
    step(); await settle();
    expired = true;
    await advance(2000); await settle();
    expect(screen.getByText(/pairing attempt expired/)).toBeTruthy();
    await advance(10000); await settle();
    expect(posts).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Generate new QR code' })); await settle();
    expect(posts).toHaveLength(2);
  });

  it('offers nothing to press where this console cannot link numbers', async () => {
    step({ writesEnabled: false }); await settle();
    expect((screen.getByRole('button', { name: 'Generate QR code' }) as HTMLButtonElement).disabled).toBe(true);
    expect(posts).toEqual([]);
    expect(screen.getByText(/cannot link WhatsApp numbers/)).toBeTruthy();
  });

  it.each([503, 504, 'network'])('continues checking the same QR after a temporary failure (%s)', async (failure) => {
    createLine.mockResolvedValue({ ok: true });
    step(); await settle();
    const original = vi.mocked(fetch).getMockImplementation()!;
    let failing = true;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes('/link-sessions/') && failing) {
        if (failure === 'network') throw new TypeError('Failed to fetch');
        return Response.json({ error: 'Gateway temporarily unavailable' }, { status: failure as number });
      }
      return original(input, init);
    });
    await advance(2000); await settle();
    expect(screen.getByAltText('WhatsApp pairing QR code')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Checking again automatically');
    failing = false; scanned = true;
    await advance(4000); await settle();
    expect(screen.getByText(/WhatsApp is connected/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(posts).toHaveLength(1);
    expect(createLine).toHaveBeenCalledExactlyOnceWith('default');
  });

  it('waits for confirmed activation after the QR disappears without starting another login', async () => {
    createLine.mockResolvedValue({ ok: true });
    step(); await settle();
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await original(input, init);
      if (String(input).includes('/link-sessions/') && !scanned) {
        return Response.json({ ...await response.json(), qrDataUrl: null });
      }
      return response;
    });
    await advance(2000); await settle();
    expect(screen.getByText('Finishing WhatsApp connection…')).toBeTruthy();
    expect(createLine).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    scanned = true;
    await advance(2000); await settle();
    expect(screen.getByText(/WhatsApp is connected/)).toBeTruthy();
    expect(posts).toHaveLength(1);
  });

  it('suspends routine account reads while pairing and reconciles them on completion', async () => {
    createLine.mockResolvedValue({ ok: true });
    step(); await settle();
    const reads = () => vi.mocked(fetch).mock.calls.filter(([url, init]) => url === '/api/accounts' && !init?.method).length;
    const before = reads();
    await advance(60_000); await settle();
    expect(reads()).toBe(before);
    scanned = true;
    await advance(2000); await settle();
    expect(screen.getByText(/WhatsApp is connected/)).toBeTruthy();
    expect(reads()).toBe(before + 1);
  });

  it('keeps the line and says why when the bot cannot configure it', async () => {
    createLine.mockResolvedValue({ ok: false, detail: 'WhatsApp reports no number for this line yet.' });
    step(); await settle();
    scanned = true;
    await advance(2000); await settle();
    await advance(3000); await settle();
    await advance(3000); await settle();
    expect(createLine).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/could not be added to your bot's configuration yet/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Continue' })).toBeTruthy();
    await advance(5000);
    expect(replace).not.toHaveBeenCalled();
  });

  it('opens the name form when no real slot exists, then generates the named line in one submit', async () => {
    accounts = [invented()];
    createLine.mockResolvedValue({ ok: true });
    step(); await settle();
    expect(screen.getByLabelText('Line name')).toBeTruthy();
    expect(posts).toEqual([]);
    fireEvent.change(screen.getByLabelText('Line name'), { target: { value: 'sales' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate QR code' })); await settle();
    expect(posts).toEqual([{ url: '/api/accounts', body: '{"id":"sales"}' }]);
    expect(screen.getByAltText('WhatsApp pairing QR code')).toBeTruthy();
    scanned = true;
    await advance(2000); await settle();
    expect(createLine).toHaveBeenCalledWith('sales');
    await advance(1500);
    expect(replace).toHaveBeenCalledWith('/onboarding/campaign');
  });

  it('uses an empty named slot even when a teammate already has a connected line', async () => {
    accounts = [invented({ configured: true, linked: true, connected: true }), invented({ id: 'sales', configured: true })];
    createLine.mockResolvedValue({ ok: true });
    step({ linkedAccountIds: [] }); await settle();
    expect(posts).toEqual([{ url: '/api/accounts/sales/link', body: '{}' }]);
    expect(screen.queryByText(/WhatsApp is connected/)).toBeNull();
    scanned = true;
    await advance(2000); await settle();
    expect(createLine).toHaveBeenCalledWith('sales');
    await advance(1500);
    expect(replace).toHaveBeenCalledWith('/onboarding/campaign');
  });

  it('offers the name form when existing lines belong to teammates', async () => {
    accounts = [invented({ configured: true, linked: true, connected: true })];
    step({ linkedAccountIds: [] }); await settle();
    expect(screen.getByLabelText('Line name')).toBeTruthy();
    expect(posts).toEqual([]);
    await advance(10000);
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    { pairingBy: 'A teammate' }, { linked: true }, { linked: null },
    { deletionPending: true }, { startBlockedReason: 'Applying configuration' },
  ])('does not take over an unavailable or saved login: %j', async (overrides) => {
    accounts = [invented({ configured: true, ...overrides })];
    step({ linkedAccountIds: [] }); await settle();
    expect(posts).toEqual([]);
    expect(screen.getByLabelText('Line name')).toBeTruthy();
  });

  it('resumes an existing pairing session without creating another QR code', async () => {
    accounts = [invented({ id: 'unused', configured: true }), invented({ configured: true, linked: null, pairingSessionId: SESSION })];
    step({ linkedAccountIds: [] }); await settle();
    expect(posts).toEqual([]);
    expect(screen.getByAltText('WhatsApp pairing QR code')).toBeTruthy();
  });

  it('recognizes a connection this invitee previously linked', async () => {
    accounts = [invented({ id: 'sales', configured: true, linked: true, connected: true })];
    step({ linkedAccountIds: ['sales'] }); await settle();
    expect(posts).toEqual([]);
    await advance(1500);
    expect(replace).toHaveBeenCalledWith('/onboarding/campaign');
  });

  it('waits for an invitee’s saved login to reconnect rather than asking for a duplicate line', async () => {
    accounts = [invented({ id: 'sales', configured: true, linked: true })];
    step({ linkedAccountIds: ['sales'] }); await settle();
    expect(screen.getByText(/Your number is linked and connecting/)).toBeTruthy();
    expect(screen.queryByLabelText('Line name')).toBeNull();
    expect(posts).toEqual([]);
    accounts = accounts.map((account) => ({ ...account, connected: true }));
    await advance(5000); await settle();
    await advance(1500);
    expect(replace).toHaveBeenCalledWith('/onboarding/campaign');
  });
});

it('keeps the onboarding QR across unchanged responses and applies a rotated QR', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  const tag = `"pairing-${'a'.repeat(64)}"`;
  let rotated = false;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (!String(input).includes('/link-sessions/')) return original(input, init);
    if (new Headers(init?.headers).get('if-none-match') === tag && !rotated)
      return new Response(null, { status: 304, headers: { ETag: tag } });
    return Response.json({ id: SESSION, accountId: pairingAccountId, state: 'waiting',
      qrDataUrl: rotated ? 'data:image/png;base64,Yg==' : 'data:image/png;base64,YQ==', expiresAt: '2026-11-26T00:02:00Z' },
      { headers: { ETag: rotated ? `"pairing-${'b'.repeat(64)}"` : tag } });
  });
  step(); await settle();
  await advance(2000); await advance(2000);
  expect(screen.getByAltText('WhatsApp pairing QR code').getAttribute('src')).toBe('data:image/png;base64,YQ==');
  rotated = true; await advance(2000);
  expect(screen.getByAltText('WhatsApp pairing QR code').getAttribute('src')).toBe('data:image/png;base64,Yg==');
  expect(posts).toHaveLength(1);
});
