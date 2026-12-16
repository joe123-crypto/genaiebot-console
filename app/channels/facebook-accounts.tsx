'use client';

import { PageNotice } from "@/app/_components/console-status";
import { useEffect, useRef, useState, useTransition } from 'react';
import { useChannelAccounts } from './use-channel-accounts';
import { initialChannelName, type ChannelOnboarding } from '@/src/domains/onboarding-channel';
import { Plus, RefreshCw, ShieldCheck, Unplug } from 'lucide-react';
import { FacebookMark } from '@/app/_components/channel-badge';
import { SettingsGroup } from '@/app/_components/settings-group';
import { StatusLabel } from '@/app/_components/status-label';
import { InfoPopover } from '@/app/_components/info-popover';
import { ConfirmDialog } from '@/app/_components/confirm-dialog';
import { useDisplayTimezone } from '@/app/_components/timezone-context';
import { displayStamp } from '@/src/lib/timezone';
import { plural } from '@/src/lib/format';
import type { FacebookLine, FacebookLinesView } from '@/src/lib/facebook-types';
import {
  checkFacebookAction, connectFacebookAction, disconnectFacebookAction, loadFacebookLines, refreshFacebookAction,
  type FacebookOutcome,
} from './facebook-actions';
import { ConnectFacebookFields, EMPTY_CONNECT, connectInput, type ConnectDraft } from './connect-facebook-dialog';

type Busy = { line: string; what: 'check' | 'refresh' | 'disconnect' } | null;

/**
 * The Channels page's Facebook band: one card per Facebook account (a line
 * `fb-<name>` on the bot), and the Connect dialog. Check and Refresh open a
 * browser on the bot, so they take up to a minute or two and say so.
 */
export function FacebookAccounts({ initial = null, writable, onboarding }: {
  /** Tests pass one; the page loads it after rendering, so a slow bot never holds up the WhatsApp lines. */
  initial?: FacebookLinesView | null;
  /** Console writes on and this person may change lines. */
  writable: boolean;
  onboarding?: ChannelOnboarding;
}) {
  const zone = useDisplayTimezone();
  const { view, reload, loading, current } = useChannelAccounts(initial, loadFacebookLines, 'Facebook accounts could not be loaded. Try again shortly.');
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [connecting, setConnecting] = useState<ConnectDraft | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState<FacebookLine | null>(null);
  const [pending, startTransition] = useTransition();
  const initialized = useRef(false);

  useEffect(() => {
    if (!onboarding || initialized.current || !current || view?.availability !== 'on') return;
    initialized.current = true;
    setConnecting({ ...EMPTY_CONNECT, name: initialChannelName(view.lines, 'fb', onboarding.defaultName) });
  }, [onboarding, view, current]);
  const report = (outcome: FacebookOutcome) => setNotice(outcome.ok ? { ok: true, text: outcome.message } : { ok: false, text: outcome.detail });

  const run = (line: string, what: 'check' | 'refresh') => {
    setBusy({ line, what }); setNotice(null);
    startTransition(async () => {
      try { report(await (what === 'check' ? checkFacebookAction(line) : refreshFacebookAction(line))); }
      finally { await reload(); setBusy(null); }
    });
  };
  const connect = () => {
    if (!connecting) return;
    setConnectError(null); setNotice(null);
    startTransition(async () => {
      const outcome = await connectFacebookAction(connecting.name, connectInput(connecting));
      if (outcome.ok && onboarding) { setConnecting(null); await onboarding.onConnected(`fb-${connecting.name}`); return; }
      await reload();
      if (outcome.ok) { setConnecting(null); report(outcome); } else setConnectError(outcome.detail);
    });
  };
  const disconnect = () => {
    if (!disconnecting) return;
    const line = disconnecting.line;
    setBusy({ line, what: 'disconnect' }); setNotice(null);
    startTransition(async () => {
      try { report(await disconnectFacebookAction(line)); setDisconnecting(null); }
      finally { await reload(); setBusy(null); }
    });
  };

  if (!view) {
    return (
      <SettingsGroup id="facebook" title="Facebook accounts">
        <div className="card card-pad lines-loading" role="status">Checking your bot for Facebook accounts…</div>
      </SettingsGroup>
    );
  }
  if (view.availability === 'off' || view.availability === 'unsupported') {
    return (
      <SettingsGroup id="facebook" title="Facebook accounts"
        description="Facebook accounts post your campaigns into the Facebook groups they have joined.">
        <section className="card card-pad settings-card">
          <p className="card-note">{view.availability === 'off'
            ? "Facebook posting isn't turned on for your bot yet."
            : "Your bot's version can't post to Facebook yet. Update the bot to connect Facebook accounts."}</p>
        </section>
      </SettingsGroup>
    );
  }

  const lines = view.lines;
  if (onboarding) return (
    <section className="card card-pad onboarding-channel-connect">
      <h2 className="card-title">Connect Facebook</h2>
      {!current ? <p role="alert">{view.availability === 'error' ? view.detail : 'Facebook account status is synchronizing.'} <button type="button" className="btn" disabled={loading} onClick={() => void reload()}>{loading ? 'Checking…' : 'Retry connection'}</button></p> : null}
      {connectError ? <PageNotice heading="Facebook connection failed" tone="error">{connectError}</PageNotice> : null}
      {connecting ? <form onSubmit={(event) => { event.preventDefault(); if (!pending && writable && current && !loading) connect(); }}>
        <ConnectFacebookFields draft={connecting} onChange={setConnecting} disabled={pending || !writable || !current || loading} hideName />
        <div className="setup-actions"><button type="submit" className="btn btn-primary" disabled={pending || !writable || !current || loading}>
          {pending ? 'Connecting Facebook…' : 'Connect Facebook'}</button></div>
      </form> : null}
    </section>
  );
  const signedIn = lines.filter((line) => line.signedIn && line.hasSession).length;
  const anyBusy = pending || busy !== null || loading || !current;
  return (
    <SettingsGroup id="facebook" title="Facebook accounts"
      description={<>Each account posts your campaigns into the Facebook groups it has joined, at most 10 posts a day and one post per group per day, a few minutes apart. Add its groups to campaigns on the Groups page.</>}
      meta={lines.length ? (
        <dl className="lines-summary">
          <div><dt>Accounts</dt><dd>{lines.length}</dd></div>
          {current ? <div><dt>Signed in</dt><dd>{signedIn}</dd></div> : null}
        </dl>
      ) : null}>
      {!current ? <>
        <PageNotice heading="Facebook status unavailable" tone="error">{view.availability === 'error' ? view.detail : 'Showing the last synchronized accounts while live status recovers.'}</PageNotice>
        <section className="card card-pad settings-card" role="status">
          <p className="card-note">{lines.length ? 'Showing previously loaded Facebook accounts. Their current status is unavailable.' : 'Facebook account status could not be loaded. Existing accounts may still be connected.'}</p>
          <button type="button" className="btn" disabled={loading} onClick={() => void reload()}>{loading ? 'Checking Facebook…' : 'Retry Facebook status'}</button>
        </section>
      </> : null}
      {notice ? <PageNotice heading="Facebook account update" tone={notice.ok ? "success" : "error"}>{notice.text}</PageNotice> : null}

      {lines.map((line) => {
        const working = busy?.line === line.line ? busy.what : null;
        const connected = line.hasSession;
        const tone = current && connected && line.signedIn ? 'pill-success' : 'pill-warning';
        const label = !current ? 'Status unavailable' : !connected ? 'Disconnected' : line.signedIn ? 'Signed in' : 'Signed out';
        return (
          <article key={line.line} className="card section settings-card line-card facebook-card" aria-label={`Facebook account ${line.line}`} aria-busy={working ? true : undefined}>
            <div className="card-head section-head line-card-head">
              <div className="section-heading">
                <h2 className="card-title line-name">
                  <FacebookMark size={19} />
                  {line.name}
                  <InfoPopover label={`Facebook account ${line.line}`}>A Facebook account your bot posts as. Its sign-in lives on your bot, never in the console.</InfoPopover>
                </h2>
                <p className="line-meta">
                  <span>{line.line}</span>
                  {line.facebookUserId ? <span>Facebook user {line.facebookUserId}</span> : null}
                </p>
              </div>
              <div className="section-actions">
                {working ? <span className="line-busy" role="status">{working === 'disconnect' ? 'Disconnecting…' : 'Opening Facebook on your bot… (up to 2 minutes)'}</span> : null}
                <StatusLabel className={`  ${tone}`}>{label}</StatusLabel>
              </div>
            </div>

            <div className="section-body">
              <dl className="line-stats">
                <div><dt>Groups</dt><dd>{line.groupCount}</dd></div>
              </dl>
              <p className="card-note facebook-times">
                <span>Groups read {line.groupsRefreshedAt ? displayStamp(line.groupsRefreshedAt, zone) : 'never'}</span>
                <span>Sign-in checked {line.checkedAt ? displayStamp(line.checkedAt, zone) : 'never'}</span>
              </p>
              {line.error && !line.signedIn ? <PageNotice heading={`${line.name}: Facebook check failed`}>Last check: {line.error}</PageNotice> : null}
              {current && !connected ? <PageNotice heading={`${line.name} is disconnected`}>Not connected: its {plural(line.groupCount, "group")} get nothing until you reconnect it.</PageNotice> : null}

              <div className="setting-row">
                <div className="setting-label">
                  <span className="setting-name heading-with-info">Facebook sign-in<InfoPopover label="Facebook sign-in">Check opens Facebook on your bot with the saved sign-in. Reconnect when it's signed out: sign in to facebook.com again and paste fresh cookies.</InfoPopover></span>
                </div>
                <div className="setting-control line-controls">
                  {connected ? (
                    <button type="button" className="btn" disabled={!writable || anyBusy} onClick={() => run(line.line, 'check')}>
                      <ShieldCheck size={15} aria-hidden="true" /> Check sign-in</button>
                  ) : null}
                  <button type="button" className="btn" disabled={!writable || anyBusy}
                    onClick={() => { setConnectError(null); setConnecting({ ...EMPTY_CONNECT, name: line.line.slice(3), fixedName: true }); }}>
                    Reconnect</button>
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-label">
                  <span className="setting-name heading-with-info">Groups<InfoPopover label="Groups">Reads the groups this account has joined on Facebook. New groups then show on the Groups page, ready to add to campaigns.</InfoPopover></span>
                </div>
                <div className="setting-control line-controls">
                  <button type="button" className="btn" disabled={!writable || anyBusy || !connected} onClick={() => run(line.line, 'refresh')}>
                    <RefreshCw size={15} aria-hidden="true" /> Refresh groups</button>
                </div>
              </div>

              {connected ? (
                <div className="setting-row">
                  <div className="setting-label">
                    <span className="setting-name heading-with-info">Disconnect<InfoPopover label="Disconnect">Deletes the saved sign-in from your bot. Its groups keep their campaigns but stop posting until you reconnect.</InfoPopover></span>
                  </div>
                  <div className="setting-control line-controls">
                    <button type="button" className="btn btn-danger-quiet" disabled={!writable || anyBusy} onClick={() => setDisconnecting(line)}>
                      <Unplug size={15} aria-hidden="true" /> Disconnect</button>
                  </div>
                </div>
              ) : null}
            </div>
          </article>
        );
      })}

      <section className="card card-pad settings-card facebook-add">
        {current && lines.length === 0 ? <p className="card-note">No Facebook accounts yet. Connect one to post campaigns into its Facebook groups.</p> : null}
        <button type="button" className={`btn${lines.length === 0 ? ' btn-primary' : ''}`} disabled={!writable || anyBusy || view.availability !== 'on'}
          onClick={() => { setConnectError(null); setConnecting({ ...EMPTY_CONNECT }); }}>
          <Plus size={16} aria-hidden="true" /> Connect a Facebook account</button>
      </section>

      {connecting ? (
        <ConfirmDialog title={connecting.fixedName ? `Reconnect ${connecting.name}` : 'Connect a Facebook account'}
          confirmLabel={connecting.fixedName ? 'Reconnect' : 'Connect'} pendingLabel="Connecting… (up to 2 minutes)"
          pending={pending} error={connectError ? { detail: connectError } : null}
          onConfirm={connect} onClose={() => setConnecting(null)}>
          <ConnectFacebookFields draft={connecting} onChange={setConnecting} disabled={pending} />
        </ConfirmDialog>
      ) : null}
      {disconnecting ? (
        <ConfirmDialog title={`Disconnect ${disconnecting.name}?`} confirmLabel="Disconnect" pendingLabel="Disconnecting…" danger
          pending={pending} onConfirm={disconnect} onClose={() => setDisconnecting(null)}>
          <p>Your bot deletes this account&apos;s saved Facebook sign-in. Its {plural(disconnecting.groupCount, 'group')} keep their
            campaigns but nothing is posted to them until you reconnect it.</p>
        </ConfirmDialog>
      ) : null}
    </SettingsGroup>
  );
}
