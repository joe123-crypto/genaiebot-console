import { afterEach, expect, it, vi } from 'vitest';
import { readLinkSession } from '@/src/lib/account-client';
import { requestPairingStatus } from '@/app/lines/account-request';

const id = '11111111-2222-3333-4444-555555555555';
const tag = `"pairing-${'a'.repeat(64)}"`;
const session = { id, accountId: 'sales', state: 'waiting', qrDataUrl: 'data:image/png;base64,AAAA', expiresAt: '2026-12-29T12:00:00Z' };
afterEach(() => vi.unstubAllGlobals());

it.each([readLinkSession, requestPairingStatus])('keeps the full snapshot on 200 and accepts bodyless 304 only with its matching validator', async read => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(session, { headers: { ETag: tag } }))
    .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: tag } }));
  vi.stubGlobal('fetch', fetch);
  expect(await read(id, null)).toEqual({ session, etag: tag });
  expect(await read(id, tag)).toEqual({ session: null, etag: tag });
  expect(fetch.mock.calls[1][1].headers['if-none-match']).toBe(tag);
  expect(fetch.mock.calls[1][1].cache).toBe('no-store');
});

it.each([readLinkSession, requestPairingStatus])('supports older servers and rejects unrequested or mismatched unchanged replies', async read => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: tag } }))
    .mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: 'wrong' } }));
  vi.stubGlobal('fetch', fetch);
  expect(await read(id, null)).toEqual({ session, etag: null });
  await expect(read(id, null)).rejects.toThrow();
  await expect(read(id, tag)).rejects.toThrow();
});

it.each([readLinkSession, requestPairingStatus])('rejects another session and preserves HTTP access refusals', async read => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ ...session, id: 'another' }))
    .mockResolvedValueOnce(Response.json({ error: 'denied' }, { status: 403 })));
  await expect(read(id, null)).rejects.toThrow();
  await expect(read(id, tag)).rejects.toThrow();
});
