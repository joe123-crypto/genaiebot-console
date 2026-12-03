// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountManager } from '@/app/lines/account-manager';
import type { WhatsAppAccount } from '@/src/lib/account-types';

let accounts: WhatsAppAccount[];
let lines: Array<{ id: string; number: string; isContact: boolean; groupCount: number; advertisingCount: number; campaignCount: number; promos: [] }>;
let support: boolean;
let failure: string | null;
let wait: Promise<void> | undefined;
let posts: string[];
const row = (id = 'test'): WhatsAppAccount => ({ id, number: '+263123456789', configured: true, enabled: true, linked: true,
  running: true, connected: true, repliesEnabled: false, hasError: false, startBlockedReason: null, pairingSessionId: null });
const settle = async () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const card = () => screen.getByRole('article', { name: `Account ${accounts[0]?.id ?? 'test'}` });
function open() { fireEvent.click(within(card()).getByRole('button', { name: 'Delete line' })); }
function confirm() {
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText(/Type/), { target: { value: accounts[0]?.id ?? 'test' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete line' }));
}
beforeEach(() => {
  vi.useFakeTimers(); posts = []; support = true; failure = null; wait = undefined;
  accounts = [row()]; lines = [{ id: 'test', number: '+263123456789', isContact: true, groupCount: 3, advertisingCount: 3, campaignCount: 1, promos: [] }];
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (init.method === 'POST') {
      posts.push(url); await wait;
      if (failure) return Response.json({ error: failure }, { status: 503 });
      const id = accounts[0]?.id ?? 'test'; accounts = []; lines = [];
      return Response.json({ id, deleted: true, removedGroups: 3, contactCleared: true });
    }
    if (url === '/api/account-membership') return Response.json({ lines, writes: { enabled: true, affectsProduction: true, fields: {}, delete: [], lineDeletion: { delete: support } } });
    return Response.json({ observedAt: '2026-12-03T10:00:00Z', accounts });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('shows permanent deletion, affected groups and contact behavior, and requires the exact line name', async () => {
  render(createElement(AccountManager, { writesEnabled: true, configWrites: true })); await settle(); open();
  const dialog = screen.getByRole('dialog', { name: 'Delete test?' });
  expect(dialog.textContent).toContain('3 groups currently use this line');
  expect(dialog.textContent).toContain('This is the contact line');
  const button = within(dialog).getByRole('button', { name: 'Delete line' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.change(within(dialog).getByLabelText(/Type/), { target: { value: 'other' } });
  expect(button.disabled).toBe(true); expect(posts).toEqual([]);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull(); expect(posts).toEqual([]);
});
it.each(['test', 'default'])('deletes %s and returns to the empty state, including after polling', async (id) => {
  accounts = [row(id)]; lines[0].id = id;
  const changed = vi.fn(); window.addEventListener('genaie:changed', changed);
  render(createElement(AccountManager, { writesEnabled: true, configWrites: true })); await settle(); open(); confirm(); await settle();
  expect(posts).toEqual([`/api/accounts/${id}/delete`]);
  expect(screen.getByText('No WhatsApp lines yet')).toBeTruthy();
  expect(changed).toHaveBeenCalled(); window.removeEventListener('genaie:changed', changed);
  await act(async () => { vi.advanceTimersByTime(60_000); }); await settle();
  expect(screen.queryByRole('article')).toBeNull();
});
it('keeps pending deletion visible, prevents duplicate submission and retains the dialog on failure', async () => {
  let finish!: () => void; wait = new Promise<void>((resolve) => { finish = resolve; });
  failure = 'Deletion is pending. Retry Delete line to finish cleanup.';
  render(createElement(AccountManager, { writesEnabled: true, configWrites: true })); await settle(); open(); confirm(); await settle();
  const dialog = screen.getByRole('dialog');
  expect((within(dialog).getByRole('button', { name: 'Deleting…' }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(dialog).getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
  finish(); await settle();
  expect(within(dialog).getByRole('alert').textContent).toContain('pending');
  expect(posts).toHaveLength(1);
  failure = null; fireEvent.click(within(dialog).getByRole('button', { name: 'Delete line' })); await settle();
  expect(screen.queryByRole('dialog')).toBeNull(); expect(posts).toHaveLength(2);
});
it.each([false, true])('explains unavailable deletion (read-only=%s)', async (readOnly) => {
  support = false;
  render(createElement(AccountManager, { writesEnabled: !readOnly, configWrites: !readOnly })); await settle();
  expect((within(card()).getByRole('button', { name: 'Delete line' }) as HTMLButtonElement).disabled).toBe(true);
  expect(within(card()).getByText(readOnly ? 'The console is in read-only mode.' : 'Deploy the companion bot update for permanent line deletion.')).toBeTruthy();
});
it('allows a configuration-only line to be deleted', async () => {
  accounts = [];
  render(createElement(AccountManager, { writesEnabled: true, configWrites: true })); await settle();
  expect((screen.getByRole('button', { name: 'Delete line' }) as HTMLButtonElement).disabled).toBe(false);
});
it('allows resuming cleanup while other account controls are blocked', async () => {
  accounts[0].deletionPending = true;
  render(createElement(AccountManager, { writesEnabled: true, configWrites: true })); await settle();
  expect((screen.getByRole('button', { name: 'Pause' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Delete line' }) as HTMLButtonElement).disabled).toBe(false);
});
it('blocks deletion during a pairing attempt', async () => {
  accounts[0].pairingBy = 'Another member';
  render(createElement(AccountManager, { writesEnabled: true, configWrites: true })); await settle();
  expect((screen.getByRole('button', { name: 'Delete line' }) as HTMLButtonElement).disabled).toBe(true);
});

it('ignores a membership response started before deletion so the removed card cannot return', async () => {
  render(createElement(AccountManager, { writesEnabled: true, configWrites: true })); await settle();
  const original = vi.mocked(fetch).getMockImplementation()!;
  const stale = { lines: [...lines], writes: { enabled: true, affectsProduction: true, fields: {}, delete: [], lineDeletion: { delete: true } } };
  let release!: (value: Response) => void;
  let held = false;
  vi.mocked(fetch).mockImplementation(async (...args) => {
    if (args[0] === '/api/account-membership' && !held) {
      held = true; return new Promise<Response>((resolve) => { release = resolve; });
    }
    return original(...args);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); await settle();
  open(); confirm(); await settle();
  await act(async () => { release(Response.json(stale)); }); await settle();
  expect(screen.queryByRole('article')).toBeNull();
});

it('retains a pending default deletion when the gateway returns an implicit placeholder', async () => {
  accounts = [{ ...row('default'), configured: false, linked: false, number: null, pairingSessionId: null, deletionPending: true }];
  lines = [];
  const view = render(createElement(AccountManager, { writesEnabled: true, configWrites: true })); await settle();
  expect(screen.getByRole('article', { name: 'Account default' })).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Delete line' }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByText('No WhatsApp lines yet')).toBeNull();
  view.unmount();
  render(createElement(AccountManager, { writesEnabled: true, configWrites: true })); await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Delete line' }));
  expect(screen.getByRole('dialog', { name: 'Delete default?' })).toBeTruthy();
});
