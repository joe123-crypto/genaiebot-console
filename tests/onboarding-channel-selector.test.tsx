// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  replace: vi.fn(), confirm: vi.fn(), facebookLines: vi.fn(), telegramLines: vi.fn(), facebookConnect: vi.fn(),
  qr: vi.fn(), poll: vi.fn(), cancel: vi.fn(), phone: vi.fn(), code: vi.fn(), password: vi.fn(), resend: vi.fn(),
  refreshTelegram: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }) }));
vi.mock('next/image', () => ({ default: (props: Record<string, unknown>) => <img src={String(props.src)} alt={String(props.alt)} /> }));
vi.mock('@/app/onboarding/actions', () => ({ confirmOnboardingChannelAction: mocks.confirm }));
vi.mock('@/app/lines/actions', () => ({ createLineAction: vi.fn() }));
vi.mock('@/app/channels/facebook-actions', () => ({ loadFacebookLines: mocks.facebookLines, connectFacebookAction: mocks.facebookConnect,
  checkFacebookAction: vi.fn(), disconnectFacebookAction: vi.fn(), refreshFacebookAction: vi.fn() }));
vi.mock('@/app/channels/telegram-actions', () => ({ loadTelegramLines: mocks.telegramLines, startTelegramQrAction: mocks.qr,
  pollTelegramQrAction: mocks.poll, cancelTelegramQrAction: mocks.cancel, startTelegramSignInAction: mocks.phone,
  submitTelegramCodeAction: mocks.code, submitTelegramPasswordAction: mocks.password, resendTelegramCodeAction: mocks.resend,
  checkTelegramAction: vi.fn(), disconnectTelegramAction: vi.fn(), refreshTelegramAction: mocks.refreshTelegram }));
import { FirstChannelLink } from '@/app/onboarding/_components/first-channel-link';

const SESSION = '12345678-1234-1234-1234-123456789abc';
async function settle() { await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); }
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms); }); await settle(); }
const mount = () => render(<StrictMode><FirstChannelLink writesEnabled configWrites defaultName="default" /></StrictMode>);
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks();
  mocks.facebookLines.mockResolvedValue({ availability: 'on', lines: [] });
  mocks.telegramLines.mockResolvedValue({ availability: 'on', lines: [] });
  mocks.facebookConnect.mockResolvedValue({ ok: true, message: 'Connected' });
  mocks.confirm.mockResolvedValue({ ok: true }); mocks.cancel.mockResolvedValue({ ok: true });
  mocks.qr.mockResolvedValue({ ok: true, step: 'qr', line: 'tg-default', attemptId: 'a'.repeat(32),
    qrDataUrl: 'data:image/png;base64,YQ==', expiresAt: Date.now() + 60000 });
  mocks.poll.mockResolvedValue({ ok: true, step: 'done', line: 'tg-default', message: 'Connected' });
  mocks.refreshTelegram.mockResolvedValue({ ok: true, message: 'Chats refreshed' });
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => Response.json(init?.method === 'POST'
    ? { id: SESSION, accountId: 'default', state: 'waiting', qrDataUrl: 'data:image/png;base64,YQ==', expiresAt: '2027-01-01T00:00:00Z' }
    : { observedAt: new Date().toISOString(), accounts: [{ id: 'default', configured: false, linked: false,
      connected: false, startBlockedReason: null, pairingSessionId: null }] })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('onboarding channel selection', () => {
  it('offers three icon buttons without starting a connection until one is selected', async () => {
    mount(); await settle();
    for (const name of ['Facebook', 'Telegram', 'WhatsApp']) expect(screen.getByRole('button', { name }).querySelector('svg')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled(); expect(mocks.telegramLines).not.toHaveBeenCalled(); expect(mocks.facebookLines).not.toHaveBeenCalled();
  });
  it('starts WhatsApp with default without asking for a line name', async () => {
    mount(); fireEvent.click(screen.getByRole('button', { name: 'WhatsApp' })); await settle();
    expect(screen.queryByLabelText('Line name')).toBeNull();
    expect(screen.getByAltText('WhatsApp pairing QR code')).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith('/api/accounts', expect.objectContaining({ method: 'POST', body: '{"id":"default"}' }));
  });
  it('starts exactly one Telegram QR attempt and advances after approval', async () => {
    mount(); fireEvent.click(screen.getByRole('button', { name: 'Telegram' })); await settle(); await advance(0);
    expect(mocks.qr).toHaveBeenCalledExactlyOnceWith('default');
    expect(screen.queryByLabelText('Account name')).toBeNull();
    expect(screen.getByAltText('Scan with Telegram to connect this account')).toBeTruthy();
    await advance(5000);
    expect(mocks.confirm).toHaveBeenCalledWith('telegram', 'tg-default');
    await advance(1500); expect(mocks.replace).toHaveBeenCalledWith('/onboarding');
  });
  it('opens Facebook details directly and uses an automatic account name', async () => {
    mount(); fireEvent.click(screen.getByRole('button', { name: 'Facebook' })); await settle();
    expect(screen.queryByLabelText('Account name')).toBeNull();
    fireEvent.change(screen.getByLabelText('c_user'), { target: { value: '1000123456789' } });
    fireEvent.change(screen.getByLabelText('xs'), { target: { value: 'session' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect Facebook' })); await settle();
    expect(mocks.facebookConnect).toHaveBeenCalledWith('default', { kind: 'pair', cUser: '1000123456789', xs: 'session' });
    expect(mocks.confirm).toHaveBeenCalledWith('facebook', 'fb-default');
    await advance(1500); expect(mocks.replace).toHaveBeenCalledWith('/onboarding');
  });
  it('cancels Telegram QR pairing when a different channel is selected', async () => {
    mount(); fireEvent.click(screen.getByRole('button', { name: 'Telegram' })); await settle(); await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Facebook' })); await settle();
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith('tg-default', 'a'.repeat(32));
    await advance(5000); expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('keeps Telegram phone-code fallback free of account-name fields', async () => {
    mocks.phone.mockResolvedValue({ ok: true, step: 'code', line: 'tg-default', message: 'Code sent in Telegram', next: null, wait: null });
    mount(); fireEvent.click(screen.getByRole('button', { name: 'Telegram' })); await settle(); await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Use a phone code' })); await settle();
    expect(screen.queryByLabelText('Account name')).toBeNull();
    fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '+263771234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' })); await settle();
    expect(mocks.phone).toHaveBeenCalledWith('default', '+263771234567', false);
    expect(screen.getByLabelText('Code')).toBeTruthy();
  });

  it('picks an unused Facebook name without replacing a saved sign-in', async () => {
    mocks.facebookLines.mockResolvedValue({ availability: 'on', lines: [{ line: 'fb-default', hasSession: true }] });
    mount(); fireEvent.click(screen.getByRole('button', { name: 'Facebook' })); await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Connect Facebook' })); await settle();
    expect(mocks.facebookConnect).toHaveBeenCalledWith('default-2', expect.any(Object));
  });

  it('retries confirmation without sending the Facebook sign-in again', async () => {
    mocks.confirm.mockResolvedValueOnce({ ok: false, detail: 'Connection could not be confirmed' });
    mount(); fireEvent.click(screen.getByRole('button', { name: 'Facebook' })); await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Connect Facebook' })); await settle();
    expect(mocks.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry confirmation' })); await settle();
    expect(mocks.facebookConnect).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    await advance(1500); expect(mocks.replace).toHaveBeenCalledWith('/onboarding');
  });

  it('keeps Telegram connected when reading chats fails and offers Continue', async () => {
    mocks.refreshTelegram.mockResolvedValue({ ok: false, detail: 'Timed out' });
    mount(); fireEvent.click(screen.getByRole('button', { name: 'Telegram' })); await settle(); await advance(0);
    await advance(5000);
    expect(screen.getByRole('alert').textContent).toContain('reading its chats failed');
    await advance(5000); expect(mocks.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(mocks.replace).toHaveBeenCalledWith('/onboarding');
  });
});
