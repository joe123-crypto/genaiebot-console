// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePairingPolling } from '@/app/lines/use-pairing-polling';

function Poll({ read, sessionId = 'first', enabled = true }: {
  read: () => Promise<boolean>; sessionId?: string; enabled?: boolean;
}) {
  usePairingPolling(read, sessionId, enabled);
  return null;
}
const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function availability(target: Document | Window, event: string, state: boolean | string) {
  await act(async () => {
    Object.defineProperty(event === 'visibilitychange' ? document : navigator,
      event === 'visibilitychange' ? 'visibilityState' : 'onLine', { configurable: true, value: state });
    target.dispatchEvent(new Event(event));
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('backs off completed failed reads at four, eight, and fifteen seconds, then resets on success', async () => {
  const read = vi.fn(async () => false);
  render(<Poll read={read} />);
  await advance(0);
  expect(read).toHaveBeenCalledTimes(1);
  for (const [delay, count] of [[4000, 2], [8000, 3], [15_000, 4], [15_000, 5]]) {
    await advance(delay - 1);
    expect(read).toHaveBeenCalledTimes(count - 1);
    await advance(1);
    expect(read).toHaveBeenCalledTimes(count);
  }
  read.mockResolvedValue(true);
  await advance(15_000);
  expect(read).toHaveBeenCalledTimes(6);
  await advance(2000);
  expect(read).toHaveBeenCalledTimes(7);
});

it('checks immediately on becoming visible or online, without overlapping a slow read', async () => {
  let release!: (value: boolean) => void;
  const read = vi.fn(() => new Promise<boolean>(resolve => { release = resolve; }));
  render(<Poll read={read} />);
  await advance(60_000);
  expect(read).toHaveBeenCalledTimes(1);
  await availability(window, 'offline', false);
  await availability(window, 'online', true);
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => release(false));
  await availability(document, 'visibilitychange', 'hidden');
  await advance(60_000);
  expect(read).toHaveBeenCalledTimes(1);
  await availability(document, 'visibilitychange', 'visible');
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => release(false));
  await availability(window, 'offline', false);
  await advance(60_000);
  expect(read).toHaveBeenCalledTimes(2);
  await availability(window, 'online', true);
  expect(read).toHaveBeenCalledTimes(3);
});

it('resets for a new attempt and cancels scheduled reads on close', async () => {
  const read = vi.fn(async () => false);
  const view = render(<Poll read={read} />);
  await advance(4000);
  expect(read).toHaveBeenCalledTimes(2);
  view.rerender(<Poll read={read} sessionId="second" />);
  await advance(0);
  expect(read).toHaveBeenCalledTimes(3);
  await advance(4000);
  expect(read).toHaveBeenCalledTimes(4);
  view.rerender(<Poll read={read} sessionId="second" enabled={false} />);
  await advance(60_000);
  expect(read).toHaveBeenCalledTimes(4);
});
