'use client';
import { AccountRequestError, message, request } from './account-request';

import { useCallback, useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from 'react';
import { Link2, Pause, Play, Plus, RefreshCw, Unplug, X } from 'lucide-react';
import { PageHead } from '@/app/_components/ui';
import { ACCOUNT_ID, type AccountsPayload, type LinkSession, type WhatsAppAccount } from '@/src/lib/account-types';
import type { LineSummary } from '@/src/domains/console';
import { campaignTitle, plural } from '@/src/lib/format';
import { displayStamp } from '@/src/lib/timezone';
import { useDisplayTimezone } from '@/app/_components/timezone-context';
import { ConfirmDialog } from '@/app/_components/confirm-dialog';
import { usePolling } from '@/app/_components/use-polling';
import { createLineAction, setContactLineAction, syncLineNumberAction } from '@/app/lines/actions';
import { FIRST_LINE_ID, lineRows, linkedNumberChange } from '@/src/domains/line-edit';
import { LINE_UNKNOWN, lineAvailability, lineStopped } from '@/src/domains/line-availability';
import { canCreateLine, canWrite } from '@/src/lib/write-capabilities';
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

export function AccountManager({ writesEnabled = false, configWrites = false, memberReadOnly = false }: {
  /** Link, Unlink, Pause and Start: the gateway's account controls. */
  writesEnabled?: boolean;
  /** The line's configuration -- its number and the contact line -- which goes
   *  through the bot's config writer, gated separately on what it accepts. */
  configWrites?: boolean;
  /** Off because of this person's access rather than the console's switch: the
   *  page already says so, and the switch's banner would point at the wrong fix. */
  memberReadOnly?: boolean;
}) {
  const displayZone = useDisplayTimezone();
  const [data, setData] = useState<AccountsPayload | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [membership, setMembership] = useState<LineSummary[] | null>(null);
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
  const [unlinking, setUnlinking] = useState<WhatsAppAccount | null>(null);
  const [relinking, setRelinking] = useState<string | null>(null);
  const [relinkDeferred, setRelinkDeferred] = useState(false);
  const [session, setSession] = useState<LinkSession | null>(null);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const sessionId = session?.id;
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
    try {
      const result = await request<{ lines: LineSummary[]; writes?: WriteCapabilities }>('/api/account-membership');
      setMembership(result.lines); setConfigCapabilities(result.writes); setMembershipError(false);
    }
    catch { setMembershipError(true); }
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
    if (!sessionId) return;
    try {
      const next = await request<LinkSession>(`/api/accounts/link-sessions/${sessionId}`);
      setSession((current) => current?.id === sessionId ? next : current);
      setPairingError(null);
      if (next.state !== 'waiting') await refresh();
      if (next.state === 'connected') void ensureLineConfig(next.accountId);
    } catch (error) {
      // Status and QR polling share a serialized gateway bridge. A busy read
      // was not executed; keep the existing QR and retry the status read.
      if (error instanceof AccountRequestError && error.status === 409) return;
      setPairingError(message(error));
      // A timed-out poll may have activated the account; reconcile live state.
      await refresh();
    }
  }, [sessionId, refresh, ensureLineConfig]);
  usePolling(refresh, 5000, !busy);
  usePolling(refreshMembership, 60_000);
  usePolling(pollSession, 2000, Boolean(sessionWaiting && !pairingError));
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

  async function act(id: string, action: 'link' | 'relink' | 'unlink' | 'pause' | 'start', create = false) {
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
        setData(await request<AccountsPayload>(`/api/accounts/${id}/${action}`, {}));
        setUnlinking(null);
        setNotice(`${id}: ${action === 'unlink' ? 'WhatsApp login cleared. Configuration and assignments retained.' : action === 'pause' ? 'Paused. Saved login retained.' : 'Started.'}`);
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
  const lineChangeGate = lineChange?.kind === 'create' ? createGate
    : lineChange?.kind === 'number' ? numberGate : contactGate;
  const unavailable = Boolean(readError || !available);
  const disabled = !writesEnabled || unavailable || Boolean(busy) || !data;
  const configured = new Map(membership?.map((line) => [line.id, line]));
  // Retain configured lines when unavailable, but never imply live state. A
  // line the gateway invented for a workspace that has made none is held back:
  // see `lineRows`.
  const { ids, hidden } = lineRows(data?.accounts, membership ?? undefined);
  const firstLine = Boolean(data) && ids.length === 0;
  // The only place a held-back line's reason can still be read.
  const blockedReason = hidden.map((account) => account.startBlockedReason).find(Boolean) ?? null;

  return (
    <>
      <PageHead title="WhatsApp lines" subtitle="Connect WhatsApp accounts and control when each line runs."
        actions={<button className="account-button account-button-primary" disabled={disabled} onClick={addLine}><Plus size={16} /> Add line</button>} />
      <div className="account-toolbar">
        <span role="status">{!available ? 'Updates paused while hidden or offline.' : readError ? 'Live status unavailable.' : data ? 'Live status · checks every 5 seconds' : 'Loading live status…'}
          {data ? <span className="account-observed">Last observed: <time dateTime={data.observedAt}>{displayStamp(data.observedAt, displayZone)}</time></span> : null}
        </span>
        <button className="account-button" disabled={!available || Boolean(busy)} onClick={() => { void refresh(); void refreshMembership(); }}><RefreshCw size={15} /> Refresh</button>
      </div>
      {!writesEnabled && !memberReadOnly ? <div className="banner">Account actions are read-only. Enable console writes to use Link, Unlink, Pause, and Start.</div> : null}
      {readError ? <div className="banner" role="alert">{readError}</div> : null}
      {actionError ? <div className="banner" role="alert">{actionError}</div> : null}
      {notice ? <p className="account-notice" role="status">{notice}</p> : null}
      {membershipError ? <p className="card-note">Configured group and campaign counts are unavailable. Account controls remain independent.</p> : null}
      {!data && !readError ? <div className="card card-pad" role="status">Checking the gateway…</div> : null}
      <div className="grid grid-two">
        {ids.map((id) => {
          const account = data?.accounts.find((a) => a.id === id);
          const line = configured.get(id);
          const state = account ? lineAvailability(account, unavailable) : LINE_UNKNOWN;
          // Someone else's pairing attempt is theirs to finish: nothing here may disturb it.
          const blocked = disabled || !account || Boolean(account.pairingBy);
          return (
            <article className="card" key={id} aria-label={`Account ${id}`}>
              <div className="card-head">
                <h2 className="card-title">{id}{line?.isContact ? <span className="pill pill-info account-contact">Contact line</span> : null}</h2>
                <span className={`pill ${state.tone}`}>{state.label}</span>
              </div>
              <div className="card-pad account-card-body">
                <div className="account-number">{account?.number ?? line?.number ?? 'Number available after linking'}</div>
                {account?.linkedBy ? <p className="card-note account-linked-by">Linked by {account.linkedBy}</p> : null}
                {account?.pairingBy ? <p className="card-note" role="status">{account.pairingBy} is linking this line right now.</p> : null}
                <p className="card-note account-policy">{account ? `Automated replies ${account.repliesEnabled ? 'enabled' : 'disabled'} · ${account.enabled ? 'Account enabled' : 'Account disabled'}` : 'Live account configuration unavailable.'}</p>
                <div className="account-stats">
                  <div><span className="stat-label">Groups</span><strong>{membershipError || !membership ? '—' : line?.groupCount ?? 0}</strong></div>
                  <div><span className="stat-label">Advertising</span><strong>{membershipError || !membership ? '—' : line?.advertisingCount ?? 0}</strong></div>
                  <div><span className="stat-label">Campaigns</span><strong>{membershipError || !membership ? '—' : line?.campaignCount ?? 0}</strong></div>
                </div>
                {line?.promos.length ? <div className="tag-row">{line.promos.map((promo) => <span className={`tag${promo.off ? ' tag-off' : ''}`} key={promo.slug}>{campaignTitle(promo.slug)} · {promo.count}</span>)}</div> : null}
                {/* The counts above are configuration. Whether anything is reaching
                    them is this line's own standing -- and this page is where it is
                    fixed, so the sentence says which way. "Cannot tell" keeps the old
                    wording, which is honest exactly when nothing can be told. */}
                {(() => {
                  const counted = !membershipError && membership ? line?.groupCount ?? 0 : null;
                  if (lineStopped(state) && counted) return <p className="card-note line-off-note">
                    Not posting: {plural(counted, 'group')} on this line {counted === 1 ? 'gets' : 'get'} nothing
                    until it is {state.standing === 'unlinked' ? 'linked' : 'started'}.
                  </p>;
                  if (state.standing === 'unknown') return <p className="card-note">Counts show configured assignments; deliveries depend on connection and account state.</p>;
                  return <p className="card-note">Counts show configured assignments.</p>;
                })()}
                {account?.startBlockedReason ? <p className="card-note">{account.startBlockedReason}</p> : null}
                {configWrites && !line && account?.linked === true && account.number ? (
                  <div className="account-config">
                    <p className="card-note">This line is linked, but it is not in the bot&apos;s configuration yet, so no group or campaign can use it.</p>
                    <div className="account-actions">
                      <button className="account-button" disabled={!createGate.allowed || linePending}
                        title={createGate.allowed ? undefined : createGate.reason}
                        onClick={() => setLineChange({ kind: 'create', id, number: account.number! })}>Add this line to the configuration</button>
                    </div>
                  </div>
                ) : null}
                {configWrites && line ? (() => {
                  const linked = account ? linkedNumberChange(line.number, account.number) : null;
                  return (
                    <div className="account-config">
                      {linked ? <p className="card-note">Adverts on this line give <strong>{line.number}</strong>, but WhatsApp reports <strong>{linked}</strong>.</p> : null}
                      <div className="account-actions">
                        {linked ? <button className="account-button" disabled={!numberGate.allowed || linePending}
                          title={numberGate.allowed ? undefined : numberGate.reason}
                          onClick={() => setLineChange({ kind: 'number', id, from: line.number, to: linked })}>Use the linked number</button> : null}
                        {line.isContact
                          ? <button className="account-button" disabled={!contactGate.allowed || linePending}
                              title={contactGate.allowed ? undefined : contactGate.reason}
                              onClick={() => setLineChange({ kind: 'no-contact', id })}>Stop using as contact line</button>
                          : <button className="account-button" disabled={!contactGate.allowed || linePending || !line.number}
                              title={!contactGate.allowed ? contactGate.reason : !line.number ? 'This line has no number yet.' : undefined}
                              onClick={() => setLineChange({ kind: 'contact', id, number: line.number })}>Make this the contact line</button>}
                      </div>
                    </div>
                  );
                })() : null}
                {account?.hasError && !unavailable ? <p className="card-note">The gateway reported a connection error. Use Link to reconnect with a QR code if the saved login is invalid.</p> : null}
                <div className="account-actions" aria-busy={busy === id}>
                  <button className="account-button" disabled={blocked || Boolean(account?.startBlockedReason) || account?.connected === true && !account.pairingSessionId}
                    onClick={() => account && link(account)}><Link2 size={15} />{account?.pairingSessionId ? 'Continue linking' : 'Link'}</button>
                  {account?.enabled ? <button className="account-button" disabled={blocked || Boolean(account.pairingSessionId)} onClick={() => void act(id, 'pause')}><Pause size={15} /> Pause</button> :
                    <button className="account-button" disabled={blocked || account?.linked !== true || Boolean(account?.startBlockedReason) || Boolean(account?.pairingSessionId)} onClick={() => void act(id, 'start')}><Play size={15} /> Start</button>}
                  <button className="account-button account-button-danger" disabled={blocked || account?.linked === false || Boolean(account?.pairingSessionId)} onClick={() => { setUnlinking(account!); setActionError(null); }}><Unplug size={15} /> Unlink</button>
                  {busy === id ? <span className="card-note" role="status">Working…</span> : null}
                </div>
              </div>
            </article>
          );
        })}
      </div>
      {firstLine ? (
        <div className="card card-pad empty">
          <h2 className="card-title">No WhatsApp lines yet</h2>
          <p>A line is one WhatsApp number this bot posts from. Add your first line and scan the QR code
            with the phone that holds the number. It is called <strong>default</strong>; you name the ones
            you add after it.</p>
          {blockedReason ? <p className="card-note">{blockedReason}</p> : null}
          {!blockedReason && !createGate.allowed
            ? <p className="card-note">{createGate.reason} The line will link, but nothing can be assigned to it until then.</p>
            : null}
          <button className="account-button account-button-primary" disabled={disabled || Boolean(blockedReason)}
            onClick={addLine}><Plus size={16} /> Add your first line</button>
        </div>
      ) : null}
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
          <label htmlFor="account-id">Line name</label>
          <input id="account-id" autoFocus value={newId} disabled={Boolean(busy)} maxLength={64} required pattern="[a-z0-9][a-z0-9_-]{0,63}" onChange={(event) => setNewId(event.target.value)} placeholder="e.g. sales" />
          <p className="card-note">Use lowercase letters, digits, underscores or hyphens. This names the line throughout the console; customers never see it. New lines have automated replies disabled and no group assignments.</p>
          {actionError ? <p role="alert">{actionError}</p> : null}
          <button className="account-button account-button-primary" disabled={disabled || !newId}>Generate QR code</button>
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
          <button className="account-button" autoFocus disabled={Boolean(busy)} onClick={() => !actionRunning.current && setRelinking(null)}>Cancel</button>
          {relinkDeferred || readError || actionError ? <button className="account-button" disabled={!available || Boolean(busy)} onClick={() => void refresh()}>Check status</button> : null}
          <button className="account-button account-button-primary" disabled={disabled} onClick={() => void act(relinking, 'relink')}>{busy ? 'Preparing QR code…' : relinkDeferred ? 'Continue relinking' : 'Replace login and show QR'}</button>
        </div>
      </Modal> : null}
      {unlinking ? <Modal title={`Unlink ${unlinking.id}?`} close={() => !busy && setUnlinking(null)}>
        <p>This stops sends and replies and clears the saved WhatsApp login. Configuration, group assignments and contact references stay in place. Connecting again requires a QR scan.</p>
        <p className="card-note">Messages already submitted to WhatsApp may still be delivered.</p>
        {actionError ? <p role="alert">{actionError}</p> : null}
        <div className="account-actions"><button className="account-button" disabled={Boolean(busy)} onClick={() => setUnlinking(null)}>Cancel</button><button className="account-button account-button-danger" disabled={disabled} onClick={() => void act(unlinking.id, 'unlink')}>Unlink account</button></div>
      </Modal> : null}
      {session ? <Modal title={`Link ${session.accountId}`} close={() => { setSession(null); setPairingError(null); }}>
        <div className="account-pairing" role="status">
          {session.state === 'waiting' && !pairingError ? <>
            <p>On your phone, open WhatsApp → Linked devices → Link a device, then scan this code.</p>
            {/* Gateway-provided PNG data only; never persist or optimize pairing QR codes. */}
            {session.qrDataUrl ? <img src={session.qrDataUrl} width={280} height={280} alt={`WhatsApp pairing QR code for ${session.accountId}`} /> : <p>Waiting for QR code…</p>}
            <p className="card-note">Waiting for your scan. Closing this dialog stops checks; Continue linking reopens the current attempt.</p>
          </> : <>
            <p>{pairingError ?? (session.state === 'connected' ? 'WhatsApp linked and the account is active.' : session.state === 'expired' ? 'This pairing attempt expired. Generate a new QR code to continue.' : 'Pairing failed. Refresh account status before trying again.')}</p>
            {pairingError ? <button className="account-button" onClick={() => setPairingError(null)}>Check pairing status</button> : null}
            {session.state === 'expired' || session.state === 'failed' ? <button className="account-button account-button-primary" disabled={disabled} onClick={() => void act(session.accountId, 'link')}>Generate new QR code</button> : null}
          </>}
        </div>
      </Modal> : null}
    </>
  );
}
