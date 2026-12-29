'use client';

import { InfoPopover } from "@/app/_components/info-popover";

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { usePolling } from '@/app/_components/use-polling';
import { usePairingPolling } from '@/app/lines/use-pairing-polling';
import { createLineAction } from '@/app/lines/actions';
import { message, pairingReadFailure, request, requestPairingStatus } from '@/app/lines/account-request';
import { ACCOUNT_ID, type AccountsPayload, type LinkSession, type WhatsAppAccount } from '@/src/lib/account-types';
import type { WriteCapabilities } from '@/src/lib/types';
import { canCreateLine } from '@/src/lib/write-capabilities';

/**
 * Link an available empty slot, creating the first default for a new owner.
 * Otherwise ask for a name. Invitees finish with their own connection, even
 * on a bot with other lines.
 *
 * An empty slot's QR code is asked for as soon as the step opens. Only once:
 * a code that expires or fails waits for a click before another is made, so an
 * unattended tab does not keep opening pairing sessions.
 *
 * Once the scan connects, the line gets its configuration document straight
 * away, as the Lines page does, so the campaign step after it has a line that
 * groups can be assigned to. Then the step says WhatsApp is connected and goes
 * on to the campaign step by itself. Only a line the bot could not take keeps
 * a Continue button, so its reason stays on screen until it has been read.
 */

type Config = { state: 'idle' | 'saving' | 'done' } | { state: 'failed'; detail: string };
const CONFIG_ATTEMPTS = 3;
const CONFIG_RETRY_MS = 3000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Long enough to see that it worked before the next step replaces it. */
const CONTINUE_AFTER_MS = 1500;

export function FirstLineLink({ writesEnabled, configWrites, nextHref, linkedAccountIds, autoCreateFirstLine = false, initialAccountName = 'default' }: {
  /** The gateway's account controls (`ACCOUNT_WRITES_ENABLED`). */
  writesEnabled: boolean;
  /** The bot's config writer (`WRITES_ENABLED`), for the line's document. */
  configWrites: boolean;
  nextHref: string;
  /** Invitees may proceed only with a line they linked, never a teammate's. */
  linkedAccountIds?: readonly string[];
  /** A new workspace's owner can pair its first line without naming a slot. */
  autoCreateFirstLine?: boolean;
  initialAccountName?: string;
}) {
  const router = useRouter();
  const [accounts, setAccounts] = useState<WhatsAppAccount[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [session, setSession] = useState<LinkSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairingError, setPairingError] = useState<ReturnType<typeof pairingReadFailure> | null>(null);
  const [busy, setBusy] = useState(false);
  const [newId, setNewId] = useState('');
  const [config, setConfig] = useState<Config>({ state: 'idle' });
  /** The one QR code fetched without a click has been asked for. */
  const [autoTried, setAutoTried] = useState(false);
  const starting = useRef(false);
  const configuring = useRef(false);

  const refresh = useCallback(async () => {
    try { setAccounts((await request<AccountsPayload>('/api/accounts')).accounts); setReadError(null); }
    catch (cause) { setReadError(message(cause)); }
  }, []);

  /** The line's configuration document. Retried briefly: WhatsApp can take a
   *  moment after the scan to report the number it is created from. */
  const configure = useCallback(async (id: string) => {
    if (configuring.current) return;
    configuring.current = true;
    setConfig({ state: 'saving' });
    try {
      const { writes } = await request<{ writes?: WriteCapabilities }>('/api/account-membership');
      const gate = canCreateLine(configWrites, writes);
      // Not an error: the line is linked either way, and the Lines page says
      // what the bot would have to accept before it can be used.
      if (!gate.allowed) { setConfig({ state: 'failed', detail: gate.reason }); return; }
      let detail = '';
      for (let attempt = 1; attempt <= CONFIG_ATTEMPTS; attempt += 1) {
        const outcome = await createLineAction(id);
        if (outcome.ok) { setConfig({ state: 'done' }); return; }
        detail = outcome.detail;
        if (attempt < CONFIG_ATTEMPTS) await wait(CONFIG_RETRY_MS);
      }
      setConfig({ state: 'failed', detail });
    } catch (cause) {
      setConfig({ state: 'failed', detail: message(cause) });
    } finally { configuring.current = false; }
  }, [configWrites]);

  // Keyed on the id, not the session: each poll replaces the session object,
  // and polling must not restart itself every time it does.
  const sessionId = session?.id;
  const pairingValidator = useRef<{ id: string; etag: string | null } | null>(null);
  const currentSession = useRef(session);
  currentSession.current = session;
  const pollSession = useCallback(async () => {
    if (!sessionId) return true;
    try {
      const result = await requestPairingStatus(sessionId, pairingValidator.current?.id === sessionId ? pairingValidator.current.etag : null);
      if (currentSession.current?.id !== sessionId) return true;
      pairingValidator.current = { id: sessionId, etag: result.etag };
      if (!result.session) { setPairingError(null); return true; }
      const next = result.session;
      setSession((current) => current?.id === next.id ? next : current);
      setPairingError(null);
      // The ordinary account poll resumes immediately when pairing finishes.
      return true;
    } catch (cause) {
      if (currentSession.current?.id !== sessionId) return true;
      setPairingError(pairingReadFailure(cause, currentSession.current.expiresAt, Boolean(currentSession.current.qrDataUrl)));
      return false;
    }
  }, [sessionId]);

  const waiting = session?.state === 'waiting';
  usePolling(refresh, 5000, !waiting && !busy);
  usePairingPolling(pollSession, sessionId, Boolean(waiting && (!pairingError || pairingError.retryable)));

  const existingConnection = accounts?.find((account) => account.connected === true &&
    (linkedAccountIds === undefined || linkedAccountIds.includes(account.id) || session?.accountId === account.id));
  const connected = session?.state === 'connected'
    ? accounts?.find((account) => account.id === session.accountId) ?? { id: session.accountId, number: null }
    : existingConnection;
  // Resume this person's pairing first; otherwise pair only a known empty
  // login. Never replace saved credentials or take over another person's QR.
  const availableSlots = accounts?.filter((account) => account.configured !== false &&
    account.connected !== true && !account.startBlockedReason && !account.deletionPending && !account.pairingBy);
  const empty = availableSlots?.find((account) => account.pairingSessionId) ??
    availableSlots?.find((account) => account.linked === false);
  // Only a known empty, implicit default may be created without a name.
  // Unknown/saved logins and a teammate's accounts are never replaced.
  const first = autoCreateFirstLine && linkedAccountIds === undefined && accounts
    ? accounts.length === 0 ? { id: 'default', configured: false, pairingSessionId: null }
    : accounts.length === 1 ? accounts.find((account) => account.id === 'default' && account.configured === false &&
      account.linked === false && account.connected !== true && !account.startBlockedReason &&
      !account.deletionPending && !account.pairingBy) : undefined : undefined;
  const connecting = !empty && !session && accounts?.some((account) => account.configured !== false &&
    account.linked === true && account.connected !== true && !account.deletionPending &&
    (linkedAccountIds === undefined || linkedAccountIds.includes(account.id)));
  const placeholderBlocked = accounts?.find((account) => account.configured === false)?.startBlockedReason;
  let inviteeSlot: Pick<WhatsAppAccount, 'id' | 'configured' | 'pairingSessionId'> | undefined;
  if (autoCreateFirstLine && initialAccountName !== 'default' && accounts && !empty && !connected && !connecting && !placeholderBlocked) {
    let name = initialAccountName;
    for (let suffix = 2; accounts.some((account) => account.id === name); suffix += 1) name = `${initialAccountName}-${suffix}`;
    inviteeSlot = { id: name, configured: false, pairingSessionId: null };
  }
  const slot = empty ?? first ?? inviteeSlot;

  const link = useCallback(async (id: string, create = false, resumeSessionId?: string | null) => {
    if (starting.current || !writesEnabled) return;
    starting.current = true;
    setBusy(true); setError(null); setPairingError(null);
    try {
      setSession(await (resumeSessionId
        ? request<LinkSession>(`/api/accounts/link-sessions/${resumeSessionId}`)
        : request<LinkSession>(create ? '/api/accounts' : `/api/accounts/${id}/link`, create ? { id } : {})));
    } catch (cause) { setError(message(cause)); }
    finally { starting.current = false; setBusy(false); }
  }, [writesEnabled]);

  const blocked = placeholderBlocked ?? null;
  /** Nothing stands between opening the step and its QR code. */
  const autoStart = !autoTried && Boolean(slot) && !connected && !session && !readError && writesEnabled;
  useEffect(() => {
    if (!autoStart || !slot) return;
    setAutoTried(true);
    void link(slot.id, slot.configured === false, slot.pairingSessionId);
  }, [autoStart, slot, link]);
  /** Account status is known; the request for a pairing code is starting. */
  const preparing = !session && !error && !readError && (busy || autoStart);
  const pairing = preparing || session?.state === 'waiting';

  // A status read can observe the scan before its pairing poll does. Either
  // signal configures this same account exactly once before we move on.
  const connectedId = connected?.id;
  useEffect(() => {
    if (connectedId && sessionId && config.state === 'idle') void configure(connectedId);
  }, [connectedId, sessionId, config.state, configure]);

  function add(event: FormEvent) {
    event.preventDefault();
    if (readError || !accounts || busy || blocked) return;
    if (!ACCOUNT_ID.test(newId)) { setError('Use 1–64 lowercase letters, digits, underscores or hyphens.'); return; }
    if (accounts.some((account) => account.id === newId && account.configured !== false)) {
      setError('That line name is already in use. Choose another name.'); return;
    }
    setAutoTried(true);
    void link(newId, true);
  }

  // A line scanned here waits for its configuration; one that was already
  // connected when the step opened has nothing to wait for.
  const proceed = Boolean(connected) && (config.state === 'done' || (config.state === 'idle' && !session));
  useEffect(() => {
    if (!proceed) return;
    const timer = setTimeout(() => router.replace(nextHref), CONTINUE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [proceed, router, nextHref]);

  if (connected) {
    return (
      <section className="card card-pad">
        <div className="heading-with-info"><h2 className="card-title"><CheckCircle2 size={16} aria-hidden /> WhatsApp is connected</h2><InfoPopover label="WhatsApp is connected">
          You can add more numbers later on the WhatsApp lines page.
        </InfoPopover></div>

        {connected.number ? <p className="line-number">{connected.number}</p> : null}
        {config.state === 'saving' ? <p className="card-note" role="status">Adding the line to your bot&apos;s configuration…</p> : null}
        {proceed ? (
          <p className="card-note" role="status">
            <Loader2 size={14} aria-hidden className="setup-spinner" /> Taking you to the next step…{' '}
            <Link prefetch={false} className="link" href={nextHref}>Go now</Link>
          </p>
        ) : null}
        {config.state === 'failed' ? (
          <p className="card-note" role="alert">
            The line is linked, but it could not be added to your bot&apos;s configuration yet: {config.detail}{' '}
            <button type="button" className="link" onClick={() => void configure(connected.id)}>Try again</button>
          </p>
        ) : null}
        {config.state === 'failed' ? (
          <div className="setup-actions">
            <Link prefetch={false} className="btn btn-primary" href={nextHref}>Continue</Link>
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <>
      {error || readError ? <div className="banner" role="alert"><AlertTriangle size={17} aria-hidden /><span>{error ?? readError}</span></div> : null}
      <section className="card card-pad">
        {accounts === null && !session ? (
          <div role="status">
            <h2 className="card-title">Getting WhatsApp ready</h2>
            <p className="card-note"><Loader2 size={17} aria-hidden className="setup-spinner" />
              {' '}Waiting for your bot to finish starting…</p>
            {readError ? <button type="button" className="btn" onClick={() => void refresh()}>Retry connection</button> : null}
          </div>
        ) : pairing ? (
          <div className="account-pairing" role="status">
            <div className="heading-with-info"><h2 className="card-title">Scan this code with WhatsApp</h2><InfoPopover label="Scan this code with WhatsApp">On your phone, open WhatsApp → Linked devices → Link a device, then scan this code.</InfoPopover></div>

            {/* Gateway-provided PNG data only; never persist or optimize pairing QR codes. */}
            {session?.qrDataUrl
              ? <img src={session.qrDataUrl} width={280} height={280} alt="WhatsApp pairing QR code" />
              : <div className="account-pairing-placeholder"><Loader2 size={20} aria-hidden className="setup-spinner" />{session ? 'Finishing WhatsApp connection…' : 'Preparing your QR code…'}</div>}
            <p className="card-note">After scanning, keep WhatsApp open while login finishes. Slow networks can take a few minutes.</p>
            {pairingError ? <p role="alert">{pairingError.detail}{pairingError.retryable ? ' Checking again automatically…' : ''}</p> : null}
            {pairingError && !pairingError.retryable ? <button type="button" className="btn" onClick={() => setPairingError(null)}>Check pairing status</button> : null}
          </div>
        ) : (
          <>
            <div className="heading-with-info"><h2 className="card-title">Link your WhatsApp number</h2><InfoPopover label="Linking WhatsApp">Scan the QR code with the phone that holds the number, just as you would link any other WhatsApp device.</InfoPopover></div>
            {session?.state === 'expired' ? <p className="card-note" role="status">This pairing attempt expired before the connection was confirmed.</p> : null}
            {session?.state === 'failed' ? <p className="card-note" role="status">Linking did not finish. Try a new code.</p> : null}
            {!writesEnabled ? <p className="card-note">This console cannot link WhatsApp numbers right now. Try again when linking is available.</p> : null}
            {blocked ? <p className="card-note">{blocked}</p> : null}
            {connecting ? (
              <p className="card-note" role="status">Your number is linked and connecting. We’ll continue automatically once it connects.</p>
            ) : session || slot ? (
              <div className="setup-actions">
                <button type="button" className="btn btn-primary"
                  onClick={() => void link(session?.accountId ?? slot!.id,
                    !session && slot?.configured === false, !session ? slot?.pairingSessionId : undefined)}
                  disabled={!writesEnabled || busy || !accounts || Boolean(readError)}>
                  {busy ? 'Preparing QR code…' : session ? 'Generate new QR code' : 'Generate QR code'}
                </button>
              </div>
            ) : (
              <form onSubmit={add} className="account-form">
                <label htmlFor="onboarding-line-name">Line name</label>
                <input id="onboarding-line-name" className="modal-input" autoFocus required maxLength={64}
                  pattern="[a-z0-9][a-z0-9_-]{0,63}" placeholder="e.g. sales" value={newId}
                  disabled={!writesEnabled || busy || !accounts || Boolean(readError) || Boolean(blocked)}
                  onChange={(event) => setNewId(event.target.value)} />
                <p className="card-note">Use lowercase letters, digits, underscores or hyphens.</p>
                <button type="submit" className="btn btn-primary"
                  disabled={!writesEnabled || busy || !accounts || !newId || Boolean(readError) || Boolean(blocked)}>
                  {busy ? 'Preparing QR code…' : 'Generate QR code'}
                </button>
              </form>
            )}
          </>
        )}
      </section>
    </>
  );
}
