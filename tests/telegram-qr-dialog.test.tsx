// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TelegramAccounts } from '@/app/channels/telegram-accounts';

const actions = vi.hoisted(() => ({ start: vi.fn(), poll: vi.fn(), cancel: vi.fn(), password: vi.fn(), refresh: vi.fn() }));
vi.mock('@/app/channels/telegram-actions', () => ({
  startTelegramQrAction: actions.start, pollTelegramQrAction: actions.poll, cancelTelegramQrAction: actions.cancel,
  submitTelegramPasswordAction: actions.password, refreshTelegramAction: actions.refresh,
  loadTelegramLines: vi.fn(async () => ({ availability: 'on', lines: [] })),
  startTelegramSignInAction: vi.fn(), submitTelegramCodeAction: vi.fn(), resendTelegramCodeAction: vi.fn(),
  checkTelegramAction: vi.fn(), disconnectTelegramAction: vi.fn(),
}));
const attemptId = 'a'.repeat(32);
const qr = () => ({ ok: true, step: 'qr', line: 'tg-shop', attemptId,
  qrDataUrl: 'data:image/png;base64,dGVzdA==', expiresAt: Date.now() + 30_000 });
const settle = async () => { await act(async () => { await Promise.resolve(); }); };
beforeEach(() => {
  vi.useFakeTimers();
  actions.start.mockResolvedValue(qr()); actions.cancel.mockResolvedValue({ ok: true });
  actions.refresh.mockResolvedValue({ ok: true, message: '12 chats.' });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });
async function openQr() {
  render(<TelegramAccounts initial={{ availability: 'on', lines: [] }} writable />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect a Telegram account' }));
  expect(screen.queryByLabelText('Phone number')).toBeNull();
  fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'shop' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show QR code' }));
  await settle();
}
it('defaults to QR and polls once at a time, then refreshes chats after approval', async () => {
  let resolve!: (value: unknown) => void;
  actions.poll.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  await openQr();
  expect(screen.getByAltText('Scan with Telegram to connect this account')).toBeDefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(actions.poll).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(actions.poll).toHaveBeenCalledTimes(1);
  await act(async () => { resolve({ ok: true, step: 'done', line: 'tg-shop', message: 'Connected tg-shop.' }); });
  expect(actions.refresh).toHaveBeenCalledWith('tg-shop');
  expect(screen.queryByRole('alertdialog')).toBeNull();
});
it('ignores a late poll after switching methods and cancels only its attempt', async () => {
  let resolve!: (value: unknown) => void;
  actions.poll.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  await openQr();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  fireEvent.click(screen.getByRole('button', { name: 'Use a phone code' }));
  expect(actions.cancel).toHaveBeenCalledWith('tg-shop', attemptId);
  expect(screen.getByLabelText('Phone number')).toBeDefined();
  await act(async () => { resolve(qr()); await vi.advanceTimersByTimeAsync(10_000); });
  expect(screen.queryByAltText('Scan with Telegram to connect this account')).toBeNull();
  expect(actions.poll).toHaveBeenCalledTimes(1);
});
it('pauses polling on error, retries explicitly, and carries QR identity into 2FA', async () => {
  actions.poll.mockResolvedValueOnce({ ok: false, detail: 'Try again.' })
    .mockResolvedValueOnce({ ok: true, step: 'password', line: 'tg-shop', hint: 'pet' });
  actions.password.mockResolvedValue({ ok: true, step: 'done', line: 'tg-shop', message: 'Connected.' });
  await openQr();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(actions.poll).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Check sign-in' }));
  await settle();
  fireEvent.change(screen.getByLabelText('Two-step verification password'), { target: { value: 'secret' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await settle();
  expect(actions.password).toHaveBeenCalledWith('tg-shop', 'secret', attemptId);
});
it('renews an expired QR and cancels on close and unmount', async () => {
  actions.start.mockResolvedValueOnce({ ...qr(), expiresAt: Date.now() + 1000 });
  actions.poll.mockImplementation(async () => qr());
  await openQr();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.queryByAltText('Scan with Telegram to connect this account')).toBeNull();
  expect(screen.getByText('Refreshing QR code…')).toBeDefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(screen.getByAltText('Scan with Telegram to connect this account')).toBeDefined();
  expect(actions.poll).toHaveBeenCalledWith('tg-shop', attemptId);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(actions.cancel).toHaveBeenCalledWith('tg-shop', attemptId);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(actions.poll).toHaveBeenCalledTimes(1);
  cleanup();
  await openQr();
  cleanup();
  expect(actions.cancel).toHaveBeenCalledTimes(2);
});

it('cancels an attempt that finishes starting after the component unmounts', async () => {
  let resolve!: (value: unknown) => void;
  actions.start.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  await openQr();
  cleanup();
  await act(async () => { resolve(qr()); });
  expect(actions.cancel).toHaveBeenCalledWith('tg-shop', attemptId);
  expect(actions.poll).not.toHaveBeenCalled();
});
