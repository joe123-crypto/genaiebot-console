'use client';

import { PageNotice } from "@/app/_components/console-status";
import { InfoPopover } from "@/app/_components/info-popover";

import { IconButton } from "@/app/_components/icon-button";
import { Plus, RefreshCw, X } from "lucide-react";
import { AccountRequestError, message, pairingReadFailure, request, requestPairingStatus } from './account-request';

import { useCallback, useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from 'react';

import { PageHead } from '@/app/_components/ui';
import { ACCOUNT_ID, type AccountsPayload, type LineDeletionResult, type LinkSession, type WhatsAppAccount } from '@/src/lib/account-types';
import type { LineSummary } from '@/src/domains/console';
import { displayStamp } from '@/src/lib/timezone';
import { useDisplayTimezone } from '@/app/_components/timezone-context';
import { ConfirmDialog } from '@/app/_components/confirm-dialog';
import { usePolling } from '@/app/_components/use-polling';
import { usePairingPolling } from './use-pairing-polling';
import { createLineAction, setContactLineAction, syncLineNumberAction } from '@/app/lines/actions';
import { FIRST_LINE_ID, lineRows } from '@/src/domains/line-edit';
import { LINE_UNKNOWN, lineAvailability } from '@/src/domains/line-availability';
import { SettingsGroup } from '@/app/_components/settings-group';
import { LineCard } from './line-card';
import { ContactLineSetting } from './contact-line-setting';
import { notifyLiveChange } from '@/app/_components/use-live';
import { canCreateLine, canDeleteLine, canWrite } from '@/src/lib/write-capabilities';
import type { WriteCapabilities } from '@/src/lib/types';

/** A change to the line's configuration, waiting for the operator's yes. */
type LineChange =
  | { kind: 'create'; id: string; number: string }
  | { kind: 'number'; id: string; from: string; to: string }
  | { kind: 'contact'; id: string; number: string }
  | { kind: 'no-contact'; id: string };

const configPending = (error: unknown) => error instanceof AccountRequestError &&
  [409, 503].includes(error.status) && /gateway configuration is still being applied/i.test(error.message);

function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); previous?.focus(); };
  }, []);
  return (
    <dialog ref={dialog} className="account-dialog" aria-labelledby="account-dialog-title" onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="account-dialog-head">
        <h2 id="account-dialog-title">{title}</h2>
        <button type="button" className="account-icon-button" aria-label="Close dialog" onClick={close}><X size={20} /></button>
      </div>
      {children}
    </dialog>
  );
}

export function AccountManager({ writesEnabled = false, configWrites = false, memberReadOnly = false, children }: {
  /** Link, Unlink, Pause and Start: the gateway's account controls. */
  writesEnabled?: boolean;
  /** The line's configuration -- its number and the contact line -- which goes
   *  through the bot's config writer, gated separately on what it accepts. */
  configWrites?: boolean;
  /** Off because of this person's access rather than the console's switch: the
   *  page already says so, and the switch's banner would point at the wrong fix. */
  memberReadOnly?: boolean;
  /** More channel bands under the WhatsApp ones (the Channels page's Facebook accounts). */
  children?: ReactNode;
}) {
  const displayZone = useDisplayTimezone();
  const [data, setData] = useState<AccountsPayload | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [membership, setMembership] = useState<LineSummary[] | null>(null);
  const membershipVersion = useRef(0);
  const [membershipError, setMembershipError] = useState(false);
  const [configCapabilities, setConfigCapabilities] = useState<WriteCapabilities | undefined>(undefined);
  const [lineChange, setLineChange] = useState<LineChange | null>(null);
  const [lineError, setLineError] = useState<{ detail: string; problems?: string[] } | null>(null);
  const [linePending, startLineChange] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const actionRunning = useRef(false);
  const reading = useRef<Promise<void> | null>(null);
  // One line is configured once. The status poll runs every 5 seconds and a
  // pairing poll every 2, so without this a slow write would be started again
  // underneath itself.
  const configuring = useRef(new Set<string>());
  const [available, setAvailable] = useState(true);
  const [adding, setAdding] = useState(false);
  const [newId, setNewId] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteSummary, setDeleteSummary] = useState<LineSummary | undefined>(undefined);
  const [deleteName, setDeleteName] = useState('');
  const [unlinking, setUnlinking] = useState<WhatsAppAccount | null>(null);
  const [relinking, setRelinking] = useState<string | null>(null);
  const [reviewingRestriction, setReviewingRestriction] = useState<string | null>(null);
  const [relinkDeferred, setRelinkDeferred] = useState(false);
  const [session, setSession] = useState<LinkSession | null>(null);
  const [pairingError, setPairingError] = useState<ReturnType<typeof pairingReadFailure> | null>(null);
  const sessionId = session?.id;
  const pairingValidator = useRef<{ id: string; etag: string | null } | null>(null);
  const currentSession = useRef(session);
  currentSession.current = session;
  const sessionWaiting = session?.state === 'waiting';

  const refresh = useCallback(() => {
    if (reading.current) return reading.current;
    const work = (async () => {
      try { setData(await request<AccountsPayload>('/api/accounts')); setReadError(null); }
      catch (error) { setReadError(message(error)); }
    })().finally(() => { reading.current = null; });
    reading.current = work;
    return work;
  }, []);
  const refreshMembership = useCallback(async () => {
    const version = membershipVersion.current;
    try {
      const result = await request<{ lines: LineSummary[]; writes?: WriteCapabilities }>('/api/account-membership');
      if (version !== membershipVersion.current) return;
      setMembership(result.lines); setConfigCapabilities(result.writes); setMembershipError(false);
    }
    catch { if (version === membershipVersion.current) setMembershipError(true); }
  }, []);
  /**
   * Give a line that has just been linked its configuration document. Done for
   * the operator rather than asked about: they have just scanned a QR code for
   * this very line, and a line the bot does not know is one nothing can use.
   */
  const ensureLineConfig = useCallback(async (id: string) => {
    const gate = canCreateLine(configWrites, configCapabilities);
    // Not an error: the line is linked either way, and the screen says beside
    // the card what the bot would have to accept before it can be used.
    if (!gate.allowed) return;
    if (configuring.current.has(id)) return;
    configuring.current.add(id);
    try {
      const outcome = await createLineAction(id);
      if (outcome.ok) { setNotice(`${id}: linked and added to the bot's configuration.`); await refreshMembership(); }
      else setActionError(outcome.detail);
    } finally { configuring.current.delete(id); }
  }, [configWrites, configCapabilities, refreshMembership]);
  const pollSession = useCallback(async () => {
    if (!sessionId) return true;
    try {
      const result = await requestPairingStatus(sessionId, pairingValidator.current?.id === sessionId ? pairingValidator.current.etag : null);
      if (currentSession.current?.id !== sessionId) return true;
      pairingValidator.current = { id: sessionId, etag: result.etag };
      if (!result.session) { setPairingError(null); return true; }
      const next = result.session;
      setSession((current) => current?.id === sessionId ? next : current);
      setPairingError(null);
      // Ordinary account/membership polls resume immediately on a terminal state.
      if (next.state === 'connected') void ensureLineConfig(next.accountId);
      return true;
    } catch (error) {
      if (currentSession.current?.id !== sessionId) return true;
      setPairingError(pairingReadFailure(error, currentSession.current.expiresAt, Boolean(currentSession.current.qrDataUrl)));
      return false;
    }
  }, [sessionId, ensureLineConfig]);
  usePolling(refresh, 30_000, !busy && !sessionWaiting, true);
  usePolling(refreshMembership, 60_000, !busy && !sessionWaiting, true);
  usePairingPolling(pollSession, sessionId, Boolean(sessionWaiting && (!pairingError || pairingError.retryable)));
  useEffect(() => {
    function update() { setAvailable(navigator.onLine && document.visibilityState === 'visible'); }
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  async function act(id: string, action: 'link' | 'relink' | 'unlink' | 'pause' | 'start' | 'recover', create = false, reviewed = false) {
    if (!writesEnabled || !available || readError || actionRunning.current) return;
    actionRunning.current = true;
    setBusy(id); setActionError(null); setNotice(null);
    let loginCleared = false;
    let preparingRelink = action === 'relink';
    try {
      // Let any earlier status read finish before checking or changing the login.
      await reading.current;
      if (action === 'relink') {
        let current: AccountsPayload;
        try { current = await request<AccountsPayload>('/api/accounts'); }
        catch (error) { setReadError(message(error)); throw error; }
        setData(current); setReadError(null);
        const account = current.accounts.find((entry) => entry.id === id);
        if (!account) throw new Error('This account is no longer available. Refresh status before trying again.');
        if (account.startBlockedReason) throw new Error(account.startBlockedReason);
        // A gateway pairing attempt takes precedence over replacing credentials.
        if (!account.pairingSessionId) {
          if (account.connected === true) {
            setRelinking(null);
            setNotice(`${id}: WhatsApp is already connected. Saved login retained.`);
            return;
          }
          if (account.linked !== false) {
            setData(await request<AccountsPayload>(`/api/accounts/${id}/unlink`, {}));
            loginCleared = true;
          }
        }
        setRelinking(null);
        preparingRelink = false;
      }
      if (action === 'link' || action === 'relink') {
        const result = await request<LinkSession>(create ? '/api/accounts' : `/api/accounts/${id}/link`, create ? { id } : {});
        setSession(result); setPairingError(null); setAdding(false); setNewId('');
      } else {
        setData(await request<AccountsPayload>(`/api/accounts/${id}/${action}`, action === 'recover' ? { reviewed } : {}));
        setUnlinking(null);
        setReviewingRestriction(null);
        setNotice(`${id}: ${action === 'unlink' ? 'WhatsApp login cleared. Configuration and assignments retained.' : action === 'pause' ? 'Paused. Saved login retained.' : action === 'recover' ? 'Recovery requested. Saved login and paused state retained.' : 'Started.'}`);
      }
    } catch (error) {
      if (preparingRelink && configPending(error)) {
        // Configuration is still applying and logout is unconfirmed. Poll status only;
        // the operator explicitly continues once the gateway has applied it.
        setRelinkDeferred(true); setActionError(null);
      } else {
        setActionError(loginCleared
          ? `Saved login cleared, but the QR code could not be generated. Use Link to try again. ${message(error)}`
          : message(error));
      }
    }
    finally {
      // A read begun before the action must not overwrite its outcome afterward.
      await reading.current;
      await refresh();
      actionRunning.current = false; setBusy(null);
    }
  }
  async function deleteLine() {
    if (!deleting || deleteName !== deleting || !deleteGate.allowed || disabled || actionRunning.current) return;
    const id = deleting;
    membershipVersion.current += 1;
    actionRunning.current = true;
    setBusy(id); setActionError(null); setNotice(null);
    try {
      await reading.current;
      // Any automatic configuration started before the dialog must finish first.
      if (configuring.current.has(id)) throw new Error('This line is still being configured. Try again shortly.');
      const result = await request<LineDeletionResult>(`/api/accounts/${id}/delete`, {});
      if (result.id !== id || result.deleted !== true) throw new Error('Deletion could not be confirmed. Refresh status before retrying Delete line.');
      setDeleting(null); setDeleteName('');
      setData((current) => current ? { ...current, accounts: current.accounts.filter((a) => a.id !== id) } : current);
      setMembership((current) => current?.filter((line) => line.id !== id) ?? current);
      notifyLiveChange();
      setNotice(`${id}: deleted. Removed ${result.removedGroups} group configuration record(s).${result.contactCleared ? ' Adverts now use their sending line’s number.' : ''}`);
    } catch (error) { setActionError(message(error)); }
    finally {
      await Promise.all([refresh(), refreshMembership()]);
      actionRunning.current = false; setBusy(null);
    }
  }
  function link(account: WhatsAppAccount) {
    if (disabled || account.startBlockedReason || account.connected === true && !account.pairingSessionId) return;
    setActionError(null);
    if (account.pairingSessionId || account.linked === false) void act(account.id, 'link');
    else { setRelinkDeferred(false); setRelinking(account.id); }
  }
  function add(event: FormEvent) {
    event.preventDefault();
    if (!ACCOUNT_ID.test(newId)) { setActionError('Use 1–64 lowercase letters, digits, underscores or hyphens.'); return; }
    if (ids.includes(newId)) { setActionError('That line already exists. Link it from its card.'); return; }
    void act(newId, 'link', true);
  }
  /** Add a line: the first one is called `default` and is not asked about. */
  function addLine() {
    setActionError(null);
    if (firstLine) void act(FIRST_LINE_ID, 'link', true);
    else setAdding(true);
  }
  function closeLineChange() { setLineChange(null); setLineError(null); }
  function applyLineChange() {
    if (!lineChange) return;
    const change = lineChange;
    startLineChange(async () => {
      const outcome = change.kind === 'create' ? await createLineAction(change.id)
        : change.kind === 'number' ? await syncLineNumberAction(change.id)
          : await setContactLineAction(change.kind === 'contact' ? change.id : null);
      if (!outcome.ok) { setLineError({ detail: outcome.detail, problems: outcome.problems }); return; }
      closeLineChange();
      setNotice(change.kind === 'create' ? `${change.id}: added to the bot's configuration with ${change.number}.`
        : change.kind === 'number' ? `${change.id}: adverts now give ${change.to}, from each campaign's next run.`
          : change.kind === 'contact' ? `${change.id} is now the contact line, from each campaign's next run.`
            : 'No contact line: each advert gives the number of the line that posts it, from its next run.');
      await refreshMembership();
    });
  }
  const numberGate = canWrite(configWrites, configCapabilities, 'lines', 'number');
  const contactGate = canWrite(configWrites, configCapabilities, 'settings', 'contact_account');
  const createGate = canCreateLine(configWrites, configCapabilities);
  const deleteGate = canDeleteLine(configWrites && writesEnabled, configCapabilities);
  const lineChangeGate = lineChange?.kind === 'create' ? createGate
    : lineChange?.kind === 'number' ? numberGate : contactGate;
  const unavailable = Boolean(readError || !available);
  const disabled = !writesEnabled || unavailable || Boolean(busy) || linePending || !data;
  const configured = new Map(membership?.map((line) => [line.id, line]));
  // Retain configured lines when unavailable, but never imply live state. A
  // line the gateway invented for a workspace that has made none is held back:
  // see `lineRows`.
  const { ids, hidden } = lineRows(data?.accounts, membership ?? undefined);
  const firstLine = Boolean(data) && ids.length === 0;
  // The only place a held-back line's reason can still be read.
  const blockedReason = hidden.map((account) => account.startBlockedReason).find(Boolean) ?? null;

  const lineCount = ids.length;
  const connectedCount = unavailable ? null : ids.filter((id) => data?.accounts.find((a) => a.id === id)?.connected === true).length;
  const contact = membership?.find((line) => line.isContact) ?? null;
  const liveText = !available ? 'Updates paused while hidden or offline'
    : readError ? 'Live status unavailable'
      : data ? 'Live' : 'Loading live status…';
  const liveTone = !available || readError ? ' is-off' : data ? ' is-live' : '';
  // Pulses only while the five-second checks are actually running.

  return (
    <div className="lines-page">
      <PageHead title="Channels" subtitle="Where your campaigns post: WhatsApp lines, Facebook accounts and Telegram accounts."
        actions={<div className="page-actions">
          <span className="live-indicator" role="status">
            <span className={`run-dot${liveTone}`} aria-hidden="true" />
            {liveText}
            {data ? <span className="live-observed">· checked <time dateTime={data.observedAt}>{displayStamp(data.observedAt, displayZone)}</time></span> : null}
          </span>
          <button type="button" className="btn btn-icon" aria-label="Refresh" title="Check status now"
            disabled={!available || Boolean(busy)} onClick={() => { void refresh(); void refreshMembership(); notifyLiveChange(); }}><RefreshCw size={15} aria-hidden="true" /></button>
          <IconButton type="button" label="Add line" tooltip="Add line" icon={Plus} variant="primary" disabled={disabled} onClick={addLine} />
        </div>} />
      <>
        {!writesEnabled && !memberReadOnly ? <PageNotice heading="Account actions are read-only" priority={90}>Account actions are read-only. Enable console writes to use Link, Unlink, Pause, and Start.</PageNotice> : null}
        {readError ? <PageNotice heading="Line status unavailable" tone="error">{readError}</PageNotice> : null}
        {actionError ? <PageNotice heading="Line action failed" tone="error">{actionError}</PageNotice> : null}
        {notice ? <PageNotice heading="Line updated" tone="success">{notice}</PageNotice> : null}
        {membershipError ? <PageNotice heading="Channel counts unavailable">Configured group and campaign counts are unavailable. Account controls remain independent.</PageNotice> : null}
      </>
      <div className="settings-page">
        <SettingsGroup id="lines" title="WhatsApp lines"
          description={<>Each line is a WhatsApp number your bot posts from. Groups are given a line on the Groups page, and their campaigns post from it. Counts are what is configured; what is delivered depends on the connection.</>}
          meta={data && lineCount ? (
            <dl className="lines-summary">
              <div><dt>Lines</dt><dd>{lineCount}</dd></div>
              <div><dt>Connected now</dt><dd>{connectedCount ?? '—'}</dd></div>
              {contact ? <div><dt>Contact line</dt><dd>{contact.id}</dd></div> : null}
            </dl>
          ) : null}>
          {!data && !readError ? <div className="card card-pad lines-loading" role="status">Checking the gateway…</div> : null}
          {ids.map((id) => {
            const account = data?.accounts.find((a) => a.id === id);
            return (
              <LineCard key={id} id={id} account={account} line={configured.get(id)}
                state={account ? lineAvailability(account, unavailable) : LINE_UNKNOWN}
                countsKnown={Boolean(membership) && !membershipError} unavailable={unavailable}
                disabled={disabled} busy={busy === id} configWrites={configWrites}
                createGate={createGate} numberGate={numberGate} linePending={linePending}
                deleteGate={deleteGate} onDelete={() => { setDeleting(id); setDeleteSummary(configured.get(id)); setDeleteName(''); setActionError(null); }}
                onLink={() => account && link(account)}
                onPause={() => void act(id, 'pause')}
                onStart={() => void act(id, 'start')}
                onRecover={() => account?.recovery?.state === 'restricted' ? setReviewingRestriction(id) : void act(id, 'recover')}
                onUnlink={() => { if (account) { setUnlinking(account); setActionError(null); } }}
                onCreate={(number) => setLineChange({ kind: 'create', id, number })}
                onSyncNumber={(from, to) => setLineChange({ kind: 'number', id, from, to })} />
            );
          })}
          {firstLine ? (
            <section className="card section settings-card lines-empty" aria-labelledby="lines-empty-title">
              <div className="heading-with-info"><h2 className="card-title" id="lines-empty-title">No WhatsApp lines yet</h2><InfoPopover label="Your first WhatsApp line">Add your first line and scan the QR code with the phone that holds the number. The first line is called default; you name the ones you add after it.</InfoPopover></div>
              {blockedReason ? <PageNotice heading="Adding a line is unavailable">{blockedReason}</PageNotice> : null}
              {!blockedReason && !createGate.allowed
                ? <p className="setting-callout">{createGate.reason} The line will link, but nothing can be assigned to it until then.</p>
                : null}
              <button type="button" className="btn btn-primary" disabled={disabled || Boolean(blockedReason)}
                onClick={addLine}><Plus size={16} aria-hidden="true" /> Add your first line</button>
            </section>
          ) : null}
        </SettingsGroup>
        {configWrites && membership?.some((line) => line.number) ? (
          <SettingsGroup id="contact" title="Contact number"
            description="The number customers are told to message. Every advert can give one line's number, or each can give the number of the line that posts it.">
            <ContactLineSetting lines={membership} gate={contactGate} pending={linePending}
              onChoose={(next, current) => setLineChange(next
                ? { kind: 'contact', id: next.id, number: next.number }
                : { kind: 'no-contact', id: current?.id ?? '' })} />
          </SettingsGroup>
        ) : null}
        {children}
      </div>
      {reviewingRestriction ? <ConfirmDialog title={`Resume ${reviewingRestriction} after review?`}
        confirmLabel="I reviewed the restriction" pending={busy === reviewingRestriction}
        error={actionError ? { detail: actionError } : null}
        onClose={() => setReviewingRestriction(null)}
        onConfirm={() => void act(reviewingRestriction, 'recover', false, true)}>
        <p>Check the restriction notice on the account’s phone and confirm the affected activity may resume. This does not remove a WhatsApp restriction. A paused line stays paused, and missed advertisements are not replayed.</p>
      </ConfirmDialog> : null}
      {lineChange ? (
        <ConfirmDialog
          title={lineChange.kind === 'create' ? `Add ${lineChange.id} to the bot's configuration?`
            : lineChange.kind === 'number' ? `Use the linked number for ${lineChange.id}?`
              : lineChange.kind === 'contact' ? `Make ${lineChange.id} the contact line?` : `Stop using ${lineChange.id} as the contact line?`}
          confirmLabel={lineChange.kind === 'create' ? 'Add the line'
            : lineChange.kind === 'number' ? 'Use the linked number' : lineChange.kind === 'contact' ? 'Make contact line' : 'Stop using it'}
          warning={lineChangeGate.allowed ? lineChangeGate.warning : undefined}
          pending={linePending}
          error={lineError}
          onConfirm={applyLineChange}
          onClose={closeLineChange}
        >
          {lineChange.kind === 'create'
            ? <p>Groups and campaigns can then be assigned to this line, and adverts it posts will give <strong>{lineChange.number}</strong> as the number to contact.</p>
            : lineChange.kind === 'number'
            ? <p>Adverts on this line will send customers to <strong>{lineChange.to}</strong> instead of {lineChange.from}, from each campaign&apos;s next run.</p>
            : lineChange.kind === 'contact'
              ? <p>Every advert will give <strong>{lineChange.number}</strong> as the number to contact, whichever line posts it, from each campaign&apos;s next run.</p>
              : <p>Each advert will give the number of the line that posts it, from each campaign&apos;s next run.</p>}
        </ConfirmDialog>
      ) : null}
      {adding ? <Modal title="Add another line" close={() => !busy && setAdding(false)}>
        <form onSubmit={add} className="account-form">
          <div className="heading-with-info"><label htmlFor="account-id">Line name</label><InfoPopover label="Line name">Use lowercase letters, digits, underscores or hyphens. Customers never see this name. New lines start with automated replies disabled and no group assignments.</InfoPopover></div>
          <input id="account-id" className="modal-input" autoFocus value={newId} disabled={Boolean(busy)} maxLength={64} required pattern="[a-z0-9][a-z0-9_-]{0,63}" onChange={(event) => setNewId(event.target.value)} placeholder="e.g. sales" />
          {actionError ? <p role="alert">{actionError}</p> : null}
          <button className="btn btn-primary" disabled={disabled || !newId}>Generate QR code</button>
        </form>
      </Modal> : null}
      {relinking ? <Modal title={`Relink ${relinking}?`} close={() => !actionRunning.current && setRelinking(null)}>
        <p>This replaces the saved WhatsApp login and stops this line until you scan the new QR code. Configuration, group assignments, contact references and automated reply policies stay in place.</p>
        {relinkDeferred ? <p role="status">{readError || !available
          ? 'Waiting for the gateway to finish its current work and apply the line change. Status checks run every 5 seconds while this page is visible and online. Continue relinking when it is ready.'
          : busy ? 'Checking the line and preparing its QR code…' : 'The gateway is ready. Continue relinking to generate the QR code.'}</p> : null}
        {actionError ? <p role="alert">{actionError}</p> : null}
        {readError && actionError !== readError ? <p role="alert">{readError}</p> : null}
        <div className="account-actions">
          <button className="btn" autoFocus disabled={Boolean(busy)} onClick={() => !actionRunning.current && setRelinking(null)}>Cancel</button>
          {relinkDeferred || readError || actionError ? <button className="btn" disabled={!available || Boolean(busy)} onClick={() => void refresh()}>Check status</button> : null}
          <button className="btn btn-primary" disabled={disabled} onClick={() => void act(relinking, 'relink')}>{busy ? 'Preparing QR code…' : relinkDeferred ? 'Continue relinking' : 'Replace login and show QR'}</button>
        </div>
      </Modal> : null}
      {deleting ? <Modal title={`Delete ${deleting}?`} close={() => { if (!actionRunning.current) { setDeleting(null); setDeleteName(''); setActionError(null); } }}>
        <p>This permanently removes the line, stops sends and replies, and clears its WhatsApp login. Connecting again requires adding a line and scanning a QR code.</p>
        <p>{data?.accounts.find((a) => a.id === deleting)?.deletionPending ? 'Deletion has started; retrying will finish the remaining cleanup.' : membershipError || !membership || !deleteSummary ? 'The affected group count is unavailable.' : `${deleteSummary?.groupCount ?? 0} groups currently use this line. Their saved bot configuration and campaign assignments will be removed.`} Saved preferences tied to this line are also removed, including groups currently offline. The actual WhatsApp groups, campaign definitions and historical records are kept.</p>
        {deleteSummary?.isContact ? <p>This is the contact line. Adverts will use each sending line’s number instead.</p> : null}
        <p className="card-note">Messages already submitted to WhatsApp may still be delivered. Changes made by others before deletion are included.</p>
        <label htmlFor="delete-line-name">Type <strong>{deleting}</strong> to confirm</label>
        <input id="delete-line-name" className="modal-input" autoFocus autoComplete="off" value={deleteName}
          disabled={Boolean(busy)} onChange={(event) => setDeleteName(event.target.value)} />
        {actionError ? <p role="alert">{actionError}</p> : null}
        <div className="account-actions">
          <button className="btn" disabled={Boolean(busy)} onClick={() => { setDeleting(null); setDeleteName(''); setActionError(null); }}>Cancel</button>
          <button className="btn btn-danger" disabled={disabled || !deleteGate.allowed || deleteName !== deleting}
            onClick={() => void deleteLine()}>{busy === deleting ? 'Deleting…' : 'Delete line'}</button>
        </div>
      </Modal> : null}
      {unlinking ? <Modal title={`Unlink ${unlinking.id}?`} close={() => !busy && setUnlinking(null)}>
        <p>This stops sends and replies and clears the saved WhatsApp login. Configuration, group assignments and contact references stay in place. Connecting again requires a QR scan.</p>
        <p className="card-note">Messages already submitted to WhatsApp may still be delivered.</p>
        {actionError ? <p role="alert">{actionError}</p> : null}
        <div className="account-actions"><button className="btn" disabled={Boolean(busy)} onClick={() => setUnlinking(null)}>Cancel</button><button className="btn btn-danger" disabled={disabled} onClick={() => void act(unlinking.id, 'unlink')}>Unlink account</button></div>
      </Modal> : null}
      {session ? <Modal title={`Link ${session.accountId}`} close={() => { setSession(null); setPairingError(null); }}>
        <div className="account-pairing" role="status">
          {session.state === 'waiting' ? <>
            <p>On your phone, open WhatsApp → Linked devices → Link a device, then scan this code.</p>
            {/* Gateway-provided PNG data only; never persist or optimize pairing QR codes. */}
            {session.qrDataUrl ? <img src={session.qrDataUrl} width={280} height={280} alt={`WhatsApp pairing QR code for ${session.accountId}`} /> : <p>Finishing WhatsApp connection…</p>}
            <p className="card-note">After scanning, keep WhatsApp open while login finishes. Slow networks can take a few minutes. Your bot keeps connecting if you close this dialog; Continue linking shows its progress.</p>
            {pairingError ? <p>{pairingError.detail}{pairingError.retryable ? ' Checking again automatically…' : ''}</p> : null}
            {pairingError && !pairingError.retryable ? <button className="btn" onClick={() => setPairingError(null)}>Check pairing status</button> : null}
          </> : <>
            <p>{pairingError?.detail ?? (session.state === 'connected' ? 'WhatsApp linked and the account is active.' : session.state === 'expired' ? 'This pairing attempt expired. Generate a new QR code to continue.' : 'Pairing failed. Refresh account status before trying again.')}</p>
            {pairingError ? <button className="btn" onClick={() => setPairingError(null)}>Check pairing status</button> : null}
            {session.state === 'expired' || session.state === 'failed' ? <button className="btn btn-primary" disabled={disabled} onClick={() => void act(session.accountId, 'link')}>Generate new QR code</button> : null}
          </>}
        </div>
      </Modal> : null}
    </div>
  );
}
