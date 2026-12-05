import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/accounts/[[...path]]/route';

const mockRequest = vi.hoisted(() => vi.fn());
const flags = vi.hoisted(() => ({ enabled: true }));
vi.mock('@/src/config', () => ({ get ACCOUNT_WRITES_ENABLED() { return flags.enabled; } }));
vi.mock('@/src/lib/account-client', async (original) => ({ ...await original<typeof import('@/src/lib/account-client')>(), accountRequest: mockRequest }));
const context = (path: string[] = []) => ({ params: Promise.resolve({ path }) });
const payload = { observedAt: '2026-11-06T00:00:00Z', accounts: [{ id: 'ads', number: null, enabled: false, linked: true, running: false, connected: false,
  repliesEnabled: false, startBlockedReason: null, hasError: false, pairingSessionId: null }] };
const post = (path: string[], body = '{}', origin = 'http://localhost:3000') => POST(new Request(`http://localhost:3000/api/accounts/${path.join('/')}`, {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, body,
}), context(path));
afterEach(() => { vi.clearAllMocks(); flags.enabled = true; });

describe('account HTTP boundary', () => {
  it('refuses direct account mutations when console writes are off', async () => {
    flags.enabled = false;
    expect((await post(['ads', 'unlink'])).status).toBe(403);
    expect(mockRequest).not.toHaveBeenCalled();
  });
  it('rejects cross-origin mutations before contacting the gateway', async () => {
    expect((await post(['ads', 'unlink'], '{}', 'https://another-site.example')).status).toBe(403);
    expect(mockRequest).not.toHaveBeenCalled();
  });
  it('uses the browser-facing host when Next supplies an internal bind URL', async () => {
    mockRequest.mockResolvedValue(payload);
    const request = new Request('http://localhost:3107/api/accounts/ads/pause', { method: 'POST', headers: { origin: 'http://127.0.0.1:3107', host: '127.0.0.1:3107', 'content-type': 'application/json' }, body: '{}' });
    expect((await POST(request, context(['ads', 'pause']))).status).toBe(200);
  });
  it('allows only known actions and valid account IDs', async () => {
    for (const path of [['ads', 'remove'], ['constructor', 'pause'], ['ads', 'pause', 'extra']]) expect((await post(path)).status).toBe(404);
    expect(mockRequest).not.toHaveBeenCalled();
  });
  it('refuses malformed, extra-field and oversized bodies', async () => {
    expect((await post(['ads', 'pause'], '{bad')).status).toBe(400);
    expect((await post(['ads', 'pause'], '{"force":true}')).status).toBe(400);
    expect((await post([], '{"id":"../default"}')).status).toBe(400);
    expect((await post([], ' '.repeat(2049))).status).toBe(413);
    expect(mockRequest).not.toHaveBeenCalled();
  });
  it('proxies pause without exposing authentication and marks the response uncacheable', async () => {
    mockRequest.mockResolvedValue(payload);
    const response = await post(['ads', 'pause']);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(payload);
    expect(mockRequest).toHaveBeenCalledWith('/ads/pause', {});
  });
  it('requires an exact boolean restriction review for recovery', async () => {
    mockRequest.mockResolvedValue(payload);
    for (const body of ['{}', '{"reviewed":"yes"}', '{"reviewed":true,"force":true}']) {
      expect((await post(['ads', 'recover'], body)).status).toBe(400);
    }
    expect(mockRequest).not.toHaveBeenCalled();
    expect((await post(['ads', 'recover'], '{"reviewed":true}')).status).toBe(200);
    expect(mockRequest).toHaveBeenCalledWith('/ads/recover', { reviewed: true });
  });
  it('rejects incomplete status instead of interpreting missing flags as paused', async () => {
    mockRequest.mockResolvedValue({ accounts: [{ id: 'ads' }] });
    expect((await GET(new Request('http://localhost:3000/api/accounts'), context())).status).toBe(502);
  });
  it('refuses arbitrary URLs and invalid QR content', async () => {
    mockRequest.mockResolvedValue({ id: 'x', accountId: 'ads', state: 'waiting', expiresAt: payload.observedAt, qrDataUrl: 'https://attacker.example/qr' });
    expect((await post(['ads', 'link'])).status).toBe(502);
  });
});

describe('the account payload contract', () => {
  const row = payload.accounts[0];
  it('accepts a bot that says whether a line is configured, and one that does not', async () => {
    for (const accounts of [[row], [{ ...row, configured: true }], [{ ...row, configured: false }]]) {
      mockRequest.mockResolvedValue({ ...payload, accounts });
      expect((await GET(new Request('http://localhost:3000/api/accounts'), context())).status).toBe(200);
    }
  });
  it('refuses a payload whose configured flag is not a boolean', async () => {
    mockRequest.mockResolvedValue({ ...payload, accounts: [{ ...row, configured: 'yes' }] });
    const response = await GET(new Request('http://localhost:3000/api/accounts'), context());
    expect(response.status).toBe(502);
    expect((await response.json()).error).toMatch(/Update the gateway API/);
  });
  it('accepts bounded recovery information and rejects malformed deadlines or states', async () => {
    const recovery = { state: 'cooldown', reasonCode: 'retry_budget', attemptCount: 5,
      nextRetryAt: '2026-12-05T09:15:00.000Z', lastConnectedAt: null, lastTransportAt: null, operatorAction: null };
    for (const [change, status] of [[{}, 200], [{ state: 'some raw error' }, 502], [{ nextRetryAt: 'private error' }, 502], [{ attemptCount: -1 }, 502]] as const) {
      mockRequest.mockResolvedValue({ ...payload, accounts: [{ ...row, recovery: { ...recovery, ...change } }] });
      expect((await GET(new Request('http://localhost:3000/api/accounts'), context())).status).toBe(status);
    }
  });
});
