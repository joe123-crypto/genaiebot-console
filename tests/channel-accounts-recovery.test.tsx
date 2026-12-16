// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ facebook: vi.fn(), telegram: vi.fn() }));
vi.mock('@/app/channels/facebook-actions', () => ({ loadFacebookLines: mocks.facebook,
  checkFacebookAction: vi.fn(), connectFacebookAction: vi.fn(), disconnectFacebookAction: vi.fn(), refreshFacebookAction: vi.fn() }));
vi.mock('@/app/channels/telegram-actions', () => ({ loadTelegramLines: mocks.telegram,
  checkTelegramAction: vi.fn(), disconnectTelegramAction: vi.fn(), refreshTelegramAction: vi.fn(), resendTelegramCodeAction: vi.fn(),
  startTelegramSignInAction: vi.fn(), startTelegramQrAction: vi.fn(), pollTelegramQrAction: vi.fn(), cancelTelegramQrAction: vi.fn(),
  submitTelegramCodeAction: vi.fn(), submitTelegramPasswordAction: vi.fn() }));
import { FacebookAccounts } from '@/app/channels/facebook-accounts';
import { TelegramAccounts } from '@/app/channels/telegram-accounts';

const common = { name: 'Saved shop', hasSession: true, signedIn: true, checkedAt: '2026-12-10T08:00:00Z',
  error: null, groupsRefreshedAt: null, groupCount: 6 };
const facebook = { availability: 'on' as const, lines: [{ ...common, line: 'fb-shop', facebookUserId: '4242' }] };
const telegram = { availability: 'on' as const, lines: [{ ...common, line: 'tg-shop', telegramUserId: '777', phone: null }] };
const failure = { availability: 'error', lines: [], detail: 'The config cannot be read right now.' };
async function settle() { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); }); }
async function advance(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe.each([
  { channel: 'Facebook', Component: FacebookAccounts, load: mocks.facebook, saved: facebook },
  { channel: 'Telegram', Component: TelegramAccounts, load: mocks.telegram, saved: telegram },
])('$channel account read recovery', ({ channel, Component, load, saved }) => {
  it('does not claim accounts are absent after a failed initial read, and recovers automatically', async () => {
    load.mockResolvedValueOnce(failure).mockResolvedValue(saved);
    render(<StrictMode><Component writable /></StrictMode>); await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(new RegExp(`No ${channel} accounts yet`))).toBeNull();
    expect(screen.getByText(/Existing accounts may still be connected/)).toBeTruthy();
    expect(screen.getByRole('button', { name: `Connect a ${channel} account` }).hasAttribute('disabled')).toBe(true);
    await advance(60_000);
    expect(screen.getByText('Saved shop')).toBeTruthy();
    expect(screen.queryByText(/status could not be loaded/)).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    await advance(120_000); expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps loaded accounts during failures and retries from the inline control', async () => {
    load.mockResolvedValueOnce(failure).mockResolvedValue(saved);
    // Each component has a channel-specific line shape; the fixtures match it.
    render(channel === 'Facebook' ? <FacebookAccounts writable initial={facebook} /> : <TelegramAccounts writable initial={telegram} />);
    await act(async () => { window.dispatchEvent(new Event('genaie:changed')); }); await settle();
    expect(screen.getByText('Saved shop')).toBeTruthy();
    expect(screen.getByText('Status unavailable')).toBeTruthy();
    expect(screen.queryByText('Signed in')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: `Retry ${channel} status` })); await settle();
    expect(screen.getByText('Saved shop')).toBeTruthy();
    expect(screen.queryByText('Status unavailable')).toBeNull();
  });

  it('marks stale indexed data as unavailable and accepts an authoritative empty recovery', async () => {
    load.mockResolvedValueOnce({ ...saved, sync: { stale: true, state: 'stale', revision: '1', syncedAt: null } })
      .mockResolvedValue({ availability: 'on', lines: [] });
    render(<Component writable />); await settle();
    expect(screen.getByText('Saved shop')).toBeTruthy();
    expect(screen.getByText('Status unavailable')).toBeTruthy();
    await advance(60_000);
    expect(screen.queryByText('Saved shop')).toBeNull();
    expect(screen.getByText(new RegExp(`No ${channel} accounts yet`))).toBeTruthy();
  });

  it('deduplicates retries and waits while the page is hidden', async () => {
    let finish!: (value: unknown) => void;
    load.mockResolvedValueOnce(failure).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(<Component writable />); await settle();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await advance(120_000); expect(load).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('genaie:changed')); });
    await advance(120_000); expect(load).toHaveBeenCalledTimes(2);
    await act(async () => finish(saved)); await settle();
    expect(screen.getByText('Saved shop')).toBeTruthy();
  });
});
