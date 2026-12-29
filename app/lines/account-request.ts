import { authFetch } from "@/src/lib/auth-browser";
import { batchRead, batchingEnabled, LiveBatchError } from "@/app/_components/live-batch";
import { PAIRING_ETAG, type PairingStatusRead } from '@/src/lib/account-types';

/** A refused account call, with the status the console's account API answered. */
export class AccountRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** GET, or POST with a JSON body, to the console's own account API. */
export async function request<T>(url: string, body?: Record<string, unknown>): Promise<T> {
  // Only public read views join the page batch. Actions and private QR
  // sessions retain their dedicated routes and fresh authorization.
  const view = url === '/api/accounts' ? 'accounts' : url === '/api/account-membership' ? 'lines' : null;
  if (body === undefined && view && batchingEnabled()) {
    try { return await batchRead<T>(view, new URLSearchParams(), AbortSignal.timeout(65_000)); }
    catch (error) {
      if (error instanceof LiveBatchError) throw new AccountRequestError(error.status, error.message);
      throw error;
    }
  }
  const response = await authFetch(url, { cache: 'no-store', signal: AbortSignal.timeout(65_000),
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const value = await response.json();
  if (!response.ok) throw new AccountRequestError(response.status, value.error || 'Account operation failed. Refresh status before retrying.');
  return value as T;
}

export const message = (error: unknown) => error instanceof Error ? error.message : 'Account controls are unavailable.';

/** Conditional reads keep QR images in component memory, never browser storage. */
export async function requestPairingStatus(sessionId: string, validator: string | null): Promise<PairingStatusRead> {
  const etag = validator && PAIRING_ETAG.test(validator) ? validator : null;
  const response = await authFetch(`/api/accounts/link-sessions/${sessionId}`, {
    cache: 'no-store', signal: AbortSignal.timeout(65_000),
    ...(etag ? { headers: { 'if-none-match': etag } } : {}),
  });
  const received = response.headers.get('etag');
  if (response.status === 304) {
    if (!etag || received !== etag) throw new AccountRequestError(502, 'Pairing status could not be confirmed. Refresh status before retrying.');
    return { session: null, etag };
  }
  const value = await response.json();
  if (!response.ok) throw new AccountRequestError(response.status, value.error || 'Pairing status is unavailable.');
  if (value?.id !== sessionId) throw new AccountRequestError(502, 'Pairing status could not be confirmed.');
  return { session: value, etag: received && PAIRING_ETAG.test(received) ? received : null };
}

/** Retry reads of the same attempt after transport failures; never replay Link. */
export function pairingReadFailure(error: unknown, expiresAt: string, awaitingScan = false) {
  const temporary = !(error instanceof AccountRequestError) ||
    [408, 409, 429, 500, 502, 503, 504].includes(error.status);
  // The phone may have paired while this browser was offline. Its last QR
  // snapshot must allow for the server's five-minute activation window too.
  const deadline = Date.parse(expiresAt) + (awaitingScan ? 300_000 : 0) + 60_000;
  return { detail: message(error), retryable: temporary && Date.now() < deadline };
}
