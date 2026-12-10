'use client';

import { useEffect, useId, useState } from 'react';

/** Where a Telegram sign-in stands in the Connect dialog. */
export type TelegramConnectDraft = {
  step: 'phone' | 'code' | 'password';
  name: string;
  /** Reconnecting an existing account: its name is not editable. */
  fixedName: boolean;
  phone: string;
  /** Set once Telegram has sent a code: the line the bot is signing in. */
  line: string | null;
  code: string;
  password: string;
  hint: string | null;
  /** What Telegram said when it sent the code. */
  sent: string | null;
  /** How a resend would send the code ("by SMS"), or null when there is no other way. */
  next: string | null;
  /** When a resend is allowed (ms since the epoch), or null for now. */
  resendAt: number | null;
};

export const EMPTY_TELEGRAM_CONNECT: TelegramConnectDraft = {
  step: 'phone', name: '', fixedName: false, phone: '', line: null, code: '', password: '', hint: null, sent: null, next: null, resendAt: null,
};

/**
 * Why a new Connect cannot go ahead, before anything is sent: a name already in
 * use would replace that account's sign-in. Reconnect (a fixed name) is the way
 * to sign an existing line in again.
 */
export function connectRefusal(draft: TelegramConnectDraft, lines: { line: string }[]): string | null {
  if (draft.step !== 'phone' || draft.fixedName) return null;
  const line = `tg-${draft.name.trim()}`;
  return lines.some((existing) => existing.line === line)
    ? `${line} already exists. Use its Reconnect, or choose another name.` : null;
}

/**
 * The Connect dialog's fields, one step at a time: the account's phone, the
 * code Telegram sends, and the two-step verification password when the account
 * has one. The fields are plain inputs with autocomplete off; nothing is
 * remembered between openings, and the password goes to the bot and no further.
 */
export function ConnectTelegramFields({ draft, onChange, disabled, onResend }: {
  draft: TelegramConnectDraft;
  onChange: (next: TelegramConnectDraft) => void;
  disabled: boolean;
  /** Asks Telegram to send the code the next way; shown when there is one. */
  onResend?: () => void;
}) {
  const id = useId();
  const set = (patch: Partial<TelegramConnectDraft>) => onChange({ ...draft, ...patch });
  if (draft.step === 'code') {
    return (
      <div className="telegram-connect">
        <p className="card-note">{draft.sent ?? 'Telegram sent a code.'} Enter it here. Don&apos;t send it to anyone, or Telegram cancels it.</p>
        <div className="form-field">
          <label htmlFor={`${id}-code`}>Code</label>
          <input id={`${id}-code`} className="modal-input" value={draft.code} disabled={disabled} inputMode="numeric"
            autoComplete="one-time-code" spellCheck={false} placeholder="12345" maxLength={10} autoFocus
            onChange={(event) => set({ code: event.target.value })} />
        </div>
        {draft.next && onResend ? <ResendCode next={draft.next} at={draft.resendAt} disabled={disabled} onResend={onResend} /> : null}
      </div>
    );
  }
  if (draft.step === 'password') {
    return (
      <div className="telegram-connect">
        <p className="card-note">This account has two-step verification. Enter its password to finish signing in.
          It goes to your bot for this sign-in only and is not stored.</p>
        <div className="form-field">
          <label htmlFor={`${id}-password`}>Two-step verification password</label>
          <input id={`${id}-password`} className="modal-input" type="password" value={draft.password} disabled={disabled}
            autoComplete="off" spellCheck={false} autoFocus
            onChange={(event) => set({ password: event.target.value })} />
          {draft.hint ? <span className="form-field-hint">Hint: {draft.hint}</span> : null}
        </div>
      </div>
    );
  }
  return (
    <div className="telegram-connect">
      <p className="card-note">Your bot signs in to Telegram as this account and posts your campaigns into the groups it is in,
        and into channels it runs. Telegram tells the account&apos;s other devices about the new sign-in.</p>
      <div className="form-field">
        <label htmlFor={`${id}-name`}>Account name</label>
        <input id={`${id}-name`} className="modal-input" value={draft.name} disabled={disabled || draft.fixedName} maxLength={40}
          autoComplete="off" spellCheck={false} placeholder="shop1"
          onChange={(event) => set({ name: event.target.value.toLowerCase() })} />
        <span className="form-field-hint">Only you see this. Lowercase letters, digits, - and _.</span>
      </div>
      <div className="form-field">
        <label htmlFor={`${id}-phone`}>Phone number</label>
        <input id={`${id}-phone`} className="modal-input" type="tel" value={draft.phone} disabled={disabled}
          autoComplete="off" spellCheck={false} placeholder="+263 77 123 4567"
          onChange={(event) => set({ phone: event.target.value })} />
        <span className="form-field-hint">The number the Telegram account is registered with, with its country code.</span>
      </div>
      <p className="card-note">Use an account that is already in regular use. Telegram limits new accounts quickly, and accounts
        whose posts are reported as spam.</p>
    </div>
  );
}

/**
 * "Didn't get it? Send it by SMS instead", once Telegram's wait is over. A
 * code Telegram says it put in the app sometimes never arrives (it holds codes
 * back for new apps signing in from servers); a resend moves it to SMS or a call.
 */
function ResendCode({ next, at, disabled, onResend }: {
  next: string; at: number | null; disabled: boolean; onResend: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const left = at === null ? 0 : Math.ceil((at - now) / 1000);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [left, now]);
  return (
    <div className="card-note telegram-resend">
      <span>Didn&apos;t get it?</span>
      <button type="button" className="btn btn-sm" disabled={disabled || left > 0} onClick={onResend}>
        Send it {next} instead</button>
      {left > 0 ? <span>You can ask in {left} s.</span> : null}
    </div>
  );
}
