import { apiOperator, auditActor } from "@/src/lib/auth";
import { apiWriteDenial } from "@/src/lib/workspace-guard";
import { getWorkspace, loadWorkspace } from "@/src/lib/workspace";
import { accountsFor, maySeeSession, othersOpenSession, recordDeleted, recordLinked, recordSession, recordUnlinked } from "@/src/lib/line-registry";
import { AccountApiError, accountRequest, checkAccounts, checkLineDeletion, checkLinkSession, readLinkSession } from '@/src/lib/account-client';
import { revalidatePath } from 'next/cache';
import { ACCOUNT_WRITES_ENABLED, WRITES_ENABLED } from '@/src/config';
import { ACCOUNT_ID } from '@/src/lib/account-types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
type Context = { params: Promise<{ path?: string[] }> };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
function failure(error: unknown) {
  return error instanceof AccountApiError ? json({ error: error.message }, error.status) : json({ error: 'Account controls are unavailable. Refresh status before retrying.' }, 502);
}
export async function GET(request: Request, context: Context) {
  const operator = await apiOperator();
  if (operator instanceof Response) return operator;
  const parts = (await context.params).path ?? [];
  if (!(parts.length === 0 || parts.length === 2 && parts[0] === 'link-sessions' && /^[a-f0-9-]{36}$/.test(parts[1]))) {
    return json({ error: 'Not found.' }, 404);
  }
  try {
    if (parts.length) {
      // A QR code is for whoever started the attempt: read fresh, so it is
      // never handed out on the strength of a stale cache.
      const workspace = await loadWorkspace(operator, { fresh: true });
      if (!maySeeSession(workspace, parts[1], operator.uid)) {
        return json({ error: 'Someone else in your workspace started this pairing attempt, so only they can see its QR code.' }, 403);
      }
      const { session, etag } = await readLinkSession(parts[1], request.headers.get('if-none-match'));
      const headers = { 'Cache-Control': 'private, no-store', ...(etag ? { ETag: etag } : {}) };
      if (!session) return new Response(null, { status: 304, headers });
      await recordLinked(operator, workspace, session);
      return Response.json(session, { headers });
    }
    const [value, workspace] = await Promise.all([accountRequest(''), getWorkspace()]);
    const accounts = checkAccounts(value);
    return json(workspace ? accountsFor(accounts, workspace, operator.uid) : accounts);
  } catch (error) { return failure(error); }
}
export async function POST(request: Request, context: Context) {
  const operator = await apiOperator();
  if (operator instanceof Response) return operator;
  if (!ACCOUNT_WRITES_ENABLED) return json({ error: 'Account controls are read-only. Set CONSOLE_WRITES=1 and configure the live gateway API to enable account actions.' }, 403);
  // A session does not authorize cross-site submissions.
  const url = new URL(request.url);
  // Next can construct request.url with its internal bind hostname. Host is
  // the browser-facing authority, so localhost and 127.0.0.1 both work.
  const origin = `${url.protocol}//${request.headers.get('host') ?? url.host}`;
  if (request.headers.get('origin') !== origin ||
      request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Same-origin requests only.' }, 403);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return json({ error: 'Expected JSON.' }, 400);
  const denied = await apiWriteDenial(operator, 'lines');
  if (denied) return denied;
  const parts = (await context.params).path ?? [];
  const action = parts[1];
  if (!(parts.length === 0 || parts.length === 2 && ACCOUNT_ID.test(parts[0]) && ['link', 'unlink', 'pause', 'start', 'delete', 'recover'].includes(action))) {
    return json({ error: 'Not found.' }, 404);
  }
  if (action === 'delete' && !WRITES_ENABLED) return json({ error: 'Configuration writes are read-only.' }, 403);
  try {
    // Bound actual streamed bytes as Content-Length may be absent or dishonest.
    const reader = request.body?.getReader();
    if (!reader) return json({ error: 'Expected JSON.' }, 400);
    let text = '';
    let size = 0;
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2048) { await reader.cancel(); return json({ error: 'Request too large.' }, 413); }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    let body: Record<string, unknown>;
    try { body = JSON.parse(text); } catch { return json({ error: 'Invalid JSON.' }, 400); }
    if (!body || Array.isArray(body) || typeof body !== 'object' ||
        (parts.length === 0 ? Object.keys(body).length !== 1 || typeof body.id !== 'string' || !ACCOUNT_ID.test(body.id)
          : action === 'recover' ? Object.keys(body).length !== 1 || typeof body.reviewed !== 'boolean'
          : Object.keys(body).length !== 0)) {
      return json({ error: 'Invalid account request.' }, 400);
    }
    const accountId = parts.length === 0 ? body.id as string : parts[0];
    const workspace = await loadWorkspace(operator, { fresh: true });
    if (parts.length === 0 || action === 'link') {
      // Link on a line someone else is pairing would hand back their QR code.
      const other = othersOpenSession(workspace, accountId, operator.uid);
      if (other) return json({ error: `${other.name || 'Someone else in your workspace'} is linking ${accountId} right now. Try again once they finish, or in a few minutes.` }, 409);
    }
    if (action === 'delete') {
      const other = othersOpenSession(workspace, accountId, operator.uid);
      if (other) return json({ error: `${other.name || 'Someone else'} is linking this line. Wait for pairing to finish or expire.` }, 409);
      const result = checkLineDeletion(await accountRequest(`/${accountId}/delete`, { actor: auditActor(operator) }), accountId);
      try { await recordDeleted(operator, workspace, accountId); }
      catch { return json({ error: 'The line was deleted, but its console pairing records could not be cleared. Retry Delete line to finish cleanup.' }, 503); }
      for (const route of ['/channels', '/groups', '/campaigns', '/schedule', '/']) revalidatePath(route, 'layout');
      return json(result);
    }
    const value = await accountRequest(parts.length ? `/${parts.join('/')}` : '', body);
    if (parts.length === 0 || action === 'link') {
      const session = checkLinkSession(value);
      await recordSession(operator, workspace, session);
      return json(session);
    }
    const accounts = checkAccounts(value);
    if (action === 'unlink') await recordUnlinked(operator, workspace, accountId);
    return json(accountsFor(accounts, workspace, operator.uid));
  } catch (error) { return failure(error); }
}
