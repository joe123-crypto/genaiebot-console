import { beforeEach, expect, it, vi } from 'vitest';
import { TEST_ACTOR } from './auth-fixture';
const mocks = vi.hoisted(() => ({ request: vi.fn(), record: vi.fn(), revalidate: vi.fn(), write: true, config: true, deny: vi.fn() }));
vi.mock('@/src/config', () => ({ get ACCOUNT_WRITES_ENABLED() { return mocks.write; }, get WRITES_ENABLED() { return mocks.config; } }));
vi.mock('@/src/lib/workspace-guard', () => ({ apiWriteDenial: mocks.deny }));
vi.mock('@/src/lib/account-client', async (original) => ({ ...await original<typeof import('@/src/lib/account-client')>(), accountRequest: mocks.request }));
vi.mock('@/src/lib/line-registry', async (original) => ({ ...await original<typeof import('@/src/lib/line-registry')>(), recordDeleted: mocks.record }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
import { POST } from '@/app/api/accounts/[[...path]]/route';
const context = { params: Promise.resolve({ path: ['test', 'delete'] }) };
const post = (body = '{}', origin = 'http://localhost:3000') => POST(new Request('http://localhost:3000/api/accounts/test/delete', {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, body,
}), context);
const result = { id: 'test', deleted: true, removedGroups: 2, contactCleared: true };
beforeEach(() => { vi.clearAllMocks(); mocks.write = mocks.config = true; mocks.deny.mockResolvedValue(null); mocks.record.mockResolvedValue(undefined); mocks.request.mockResolvedValue(result); });
it('forwards only the server actor and clears registry records after confirmed deletion', async () => {
  const response = await post(); expect(response.status).toBe(200); expect(await response.json()).toEqual(result);
  expect(mocks.request).toHaveBeenCalledWith('/test/delete', { actor: TEST_ACTOR });
  expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ uid: 'test-operator' }), expect.objectContaining({ id: 'test-workspace' }), 'test');
  expect(mocks.revalidate).toHaveBeenCalledWith('/channels', 'layout');
});
it('rejects spoofed actors, cross-origin requests and oversized bodies', async () => {
  expect((await post('{"actor":"someone else"}')).status).toBe(400);
  expect((await post('{}', 'https://evil.example')).status).toBe(403);
  expect((await post(' '.repeat(2049))).status).toBe(413);
  expect(mocks.request).not.toHaveBeenCalled();
});
it('requires both write switches and Lines permission', async () => {
  mocks.write = false; expect((await post()).status).toBe(403);
  mocks.write = true; mocks.config = false; expect((await post()).status).toBe(403);
  mocks.config = true; mocks.deny.mockResolvedValue(Response.json({ error: 'read-only' }, { status: 403 }));
  expect((await post()).status).toBe(403); expect(mocks.request).not.toHaveBeenCalled();
});
it('never clears the registry on an uncertain or malformed result', async () => {
  mocks.request.mockResolvedValue({ ...result, deleted: false });
  expect((await post()).status).toBe(502); expect(mocks.record).not.toHaveBeenCalled();
});
it('reports cleanup failure after the bot completes so a retry can finish it', async () => {
  mocks.record.mockRejectedValueOnce(new Error('offline'));
  const response = await post(); expect(response.status).toBe(503);
  expect((await response.json()).error).toMatch(/line was deleted/);
  expect((await post()).status).toBe(200);
});
