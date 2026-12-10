'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { Plus, RefreshCw, ShieldCheck, Unplug } from 'lucide-react';
import { TelegramMark } from '@/app/_components/channel-badge';
import { SettingsGroup } from '@/app/_components/settings-group';
import { StatusLabel } from '@/app/_components/status-label';
import { InfoPopover } from '@/app/_components/info-popover';
import { ConfirmDialog } from '@/app/_components/confirm-dialog';
import { useDisplayTimezone } from '@/app/_components/timezone-context';
import { displayStamp } from '@/src/lib/timezone';
import { plural } from '@/src/lib/format';
import type { TelegramLine, TelegramLinesView } from '@/src/lib/telegram-types';
import {
  checkTelegramAction, disconnectTelegramAction, loadTelegramLines, refreshTelegramAction, resendTelegramCodeAction,
  startTelegramSignInAction,
  submitTelegramCodeAction, submitTelegramPasswordAction, type TelegramOutcome, type TelegramSignInOutcome,
} from './telegram-actions';
import { ConnectTelegramFields, EMPTY_TELEGRAM_CONNECT, connectRefusal, type TelegramConnectDraft } from './connect-telegram-dialog';

type Busy = { line: string; what: 'check' | 'refresh' | 'disconnect' } | null;

const CONFIRM: Record<TelegramConnectDraft['step'], { label: string; pending: string }> = {
  phone: { label: 'Send code', pending: 'Asking Telegram for a code…' },
  code: { label: 'Sign in', pending: 'Signing in… (up to a minute)' },
  password: { label: 'Sign in', pending: 'Signing in… (up to a minute)' },
};

/**
 * The Channels page's Telegram band: one card per Telegram account (a line
 * `tg-<name>` on the bot), and the Connect dialog, which signs the account in
 * on the bot in up to three steps.
 */
export function TelegramAccounts({ initial = null, writable }: {
  /** Tests pass one; the page loads it after rendering, so a slow bot never holds up the WhatsApp lines. */
  initial?: TelegramLinesView | null;
  /** Console writes on and this person may change lines. */
  writable: boolean;
}) {
  const zone = useDisplayTimezone();
  const [view, setView] = useState<TelegramLinesView | null>(initial);
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [connecting, setConnecting] = useState<TelegramConnectDraft | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState<TelegramLine | null>(null);
  const [pending, startTransition] = useTransition();

  const reload = useCallback(async () => {
    try { setView(await loadTelegramLines()); }
    catch { setView({ availability: 'error', lines: [], detail: 'Telegram accounts could not be loaded. Refresh the page to try again.' }); }
  }, []);
  useEffect(() => { if (!initial) void reload(); }, [initial, reload]);
  const report = (outcome: TelegramOutcome) => setNotice(outcome.ok ? { ok: true, text: outcome.message } : { ok: false, text: outcome.detail });

  const run = (line: string, what: 'check' | 'refresh') => {
    setBusy({ line, what }); setNotice(null);
    startTransition(async () => {
      try { report(await (what === 'check' ? checkTelegramAction(line) : refreshTelegramAction(line))); }
      finally { await reload(); setBusy(null); }
    });
  };

  const advance = (draft: TelegramConnectDraft, outcome: TelegramSignInOutcome) => {
    if (!outcome.ok) { setConnectError(outcome.detail); return; }
    if (outcome.step === 'code') {
      setConnecting({ ...draft, step: 'code', line: outcome.line, sent: outcome.message, code: '', next: outcome.next,
        resendAt: outcome.wait ? Date.now() + outcome.wait * 1000 : null });
      return;
    }
    if (outcome.step === 'password') { setConnecting({ ...draft, step: 'password', line: outcome.line, hint: outcome.hint, code: '', password: '' }); return; }
    setConnecting(null);
    setNotice({ ok: true, text: outcome.message });
  };
  const connect = () => {
    const draft = connecting;
    if (!draft) return;
    setConnectError(null); setNotice(null);
    const refusal = connectRefusal(draft, view?.lines ?? []);
    if (refusal) { setConnectError(refusal); return; }
    startTransition(async () => {
      const outcome = draft.step === 'phone' ? await startTelegramSignInAction(draft.name, draft.phone, draft.fixedName)
        : draft.step === 'code' ? await submitTelegramCodeAction(draft.line ?? '', draft.code)
        : await submitTelegramPasswordAction(draft.line ?? '', draft.password);
      advance(draft, outcome);
      if (!outcome.ok || outcome.step !== 'done') return;
      // Signed in: read its chats as a request of its own (it can take minutes).
      await reload();
      setBusy({ line: outcome.line, what: 'refresh' });
      try {
        const read = await refreshTelegramAction(outcome.line);
        setNotice(read.ok ? { ok: true, text: `${outcome.message} ${read.message}` }
          : { ok: false, text: `${outcome.message} Reading its chats failed: ${read.detail} Use Refresh chats to try again.` });
      } finally { await reload(); setBusy(null); }
    });
  };
  const resend = () => {
    const draft = connecting;
    if (!draft || draft.step !== 'code' || !draft.line) return;
    setConnectError(null);
    startTransition(async () => advance(draft, await resendTelegramCodeAction(draft.line ?? '')));
  };
  const disconnect = () => {
    if (!disconnecting) return;
    const line = disconnecting.line;
    setBusy({ line, what: 'disconnect' }); setNotice(null);
    startTransition(async () => {
      try { report(await disconnectTelegramAction(line)); setDisconnecting(null); }
      finally { await reload(); setBusy(null); }
    });
  };

  if (!view) {
    return (
      <SettingsGroup id="telegram" title="Telegram accounts">
        <div className="card card-pad lines-loading" role="status">Checking your bot for Telegram accounts…</div>
      </SettingsGroup>
    );
  }
  if (view.availability === 'off' || view.availability === 'unsupported') {
    return (
      <SettingsGroup id="telegram" title="Telegram accounts"
        description="Telegram accounts post your campaigns into the Telegram groups they are in.">
        <section className="card card-pad settings-card">
          <p className="card-note">{view.availability === 'off'
            ? "Telegram posting isn't turned on for your bot yet."
            : "Your bot's version can't post to Telegram yet. Update the bot to connect Telegram accounts."}</p>
        </section>
      </SettingsGroup>
    );
  }

  const lines = view.lines;
  const signedIn = lines.filter((line) => line.signedIn && line.hasSession).length;
  const anyBusy = pending || busy !== null;
  const step = connecting ? CONFIRM[connecting.step] : null;
  return (
    <SettingsGroup id="telegram" title="Telegram accounts"
      description={<>Each account posts your campaigns into the Telegram groups it can write in, and the channels it runs:
        at most 30 posts a day and one post per chat per campaign per day, a minute or more apart. Add its chats to campaigns on the Groups page.</>}
      meta={lines.length ? (
        <dl className="lines-summary">
          <div><dt>Accounts</dt><dd>{lines.length}</dd></div>
          <div><dt>Signed in</dt><dd>{signedIn}</dd></div>
        </dl>
      ) : null}>
      {view.availability === 'error' ? <p className="banner banner-slim" role="alert">{view.detail}</p> : null}
      {notice ? <p className={`banner banner-slim${notice.ok ? ' banner-ok' : ''}`} role={notice.ok ? 'status' : 'alert'}>{notice.text}</p> : null}

      {lines.map((line) => {
        const working = busy?.line === line.line ? busy.what : null;
        const connected = line.hasSession;
        const tone = connected && line.signedIn ? 'pill-success' : 'pill-warning';
        const label = !connected ? 'Disconnected' : line.signedIn ? 'Signed in' : 'Signed out';
        return (
          <article key={line.line} className="card section settings-card line-card telegram-card" aria-label={`Telegram account ${line.line}`} aria-busy={working ? true : undefined}>
            <div className="card-head section-head line-card-head">
              <div className="section-heading">
                <h2 className="card-title line-name">
                  <TelegramMark size={19} />
                  {line.name}
                  <InfoPopover label={`Telegram account ${line.line}`}>A Telegram account your bot posts as. Its sign-in lives on your bot, never in the console.</InfoPopover>
                </h2>
                <p className="line-meta">
                  <span>{line.line}</span>
                  {line.phone ? <span>{line.phone}</span> : null}
                </p>
              </div>
              <div className="section-actions">
                {working ? <span className="line-busy" role="status">{working === 'disconnect' ? 'Disconnecting…'
                  : working === 'refresh' ? 'Reading its chats on Telegram… (up to 2 minutes)' : 'Asking Telegram…'}</span> : null}
                <StatusLabel className={`  ${tone}`}>{label}</StatusLabel>
              </div>
            </div>

            <div className="section-body">
              <dl className="line-stats">
                <div><dt>Chats</dt><dd>{line.groupCount}</dd></div>
              </dl>
              <p className="card-note facebook-times">
                <span>Chats read {line.groupsRefreshedAt ? displayStamp(line.groupsRefreshedAt, zone) : 'never'}</span>
                <span>Sign-in checked {line.checkedAt ? displayStamp(line.checkedAt, zone) : 'never'}</span>
              </p>
              {line.error && !line.signedIn ? <p className="setting-callout is-warning">Last check: {line.error}</p> : null}
              {!connected ? <p className="setting-callout is-warning">Not connected: its {plural(line.groupCount, 'chat')} get nothing until you reconnect it.</p> : null}

              <div className="setting-row">
                <div className="setting-label">
                  <span className="setting-name heading-with-info">Telegram sign-in<InfoPopover label="Telegram sign-in">Check asks Telegram whether the saved sign-in still works. If the account was signed out (from Settings → Devices, say), reconnect it with a new code.</InfoPopover></span>
                </div>
                <div className="setting-control line-controls">
                  {connected ? (
                    <button type="button" className="btn" disabled={!writable || anyBusy} onClick={() => run(line.line, 'check')}>
                      <ShieldCheck size={15} aria-hidden="true" /> Check sign-in</button>
                  ) : null}
                  <button type="button" className="btn" disabled={!writable || anyBusy}
                    onClick={() => { setConnectError(null); setConnecting({ ...EMPTY_TELEGRAM_CONNECT, name: line.line.slice(3), fixedName: true, phone: line.phone ?? '' }); }}>
                    Reconnect</button>
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-label">
                  <span className="setting-name heading-with-info">Chats<InfoPopover label="Chats">Reads the groups this account can post in, and the channels it runs. New ones then show on the Groups page, ready to add to campaigns.</InfoPopover></span>
                </div>
                <div className="setting-control line-controls">
                  <button type="button" className="btn" disabled={!writable || anyBusy || !connected} onClick={() => run(line.line, 'refresh')}>
                    <RefreshCw size={15} aria-hidden="true" /> Refresh chats</button>
                </div>
              </div>

              {connected ? (
                <div className="setting-row">
                  <div className="setting-label">
                    <span className="setting-name heading-with-info">Disconnect<InfoPopover label="Disconnect">Signs your bot out of this account on Telegram and deletes the saved sign-in. Its chats keep their campaigns but stop posting until you reconnect.</InfoPopover></span>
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
        {lines.length === 0 ? <p className="card-note">No Telegram accounts yet. Connect one to post campaigns into its Telegram groups.</p> : null}
        <button type="button" className={`btn${lines.length === 0 ? ' btn-primary' : ''}`} disabled={!writable || anyBusy || view.availability !== 'on'}
          onClick={() => { setConnectError(null); setConnecting({ ...EMPTY_TELEGRAM_CONNECT }); }}>
          <Plus size={16} aria-hidden="true" /> Connect a Telegram account</button>
      </section>

      {connecting && step ? (
        <ConfirmDialog title={connecting.fixedName ? `Reconnect ${connecting.name}` : 'Connect a Telegram account'}
          confirmLabel={step.label} pendingLabel={step.pending}
          pending={pending} error={connectError ? { detail: connectError } : null}
          onConfirm={connect} onClose={() => setConnecting(null)}>
          <ConnectTelegramFields draft={connecting} onChange={setConnecting} disabled={pending} onResend={resend} />
        </ConfirmDialog>
      ) : null}
      {disconnecting ? (
        <ConfirmDialog title={`Disconnect ${disconnecting.name}?`} confirmLabel="Disconnect" pendingLabel="Disconnecting…" danger
          pending={pending} onConfirm={disconnect} onClose={() => setDisconnecting(null)}>
          <p>Your bot signs out of this Telegram account and deletes its saved sign-in. Its {plural(disconnecting.groupCount, 'chat')} keep their
            campaigns but nothing is posted to them until you reconnect it.</p>
        </ConfirmDialog>
      ) : null}
    </SettingsGroup>
  );
}
