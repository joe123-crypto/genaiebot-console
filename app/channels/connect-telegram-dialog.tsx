'use client';

import { useId } from 'react';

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
};

export const EMPTY_TELEGRAM_CONNECT: TelegramConnectDraft = {
  step: 'phone', name: '', fixedName: false, phone: '', line: null, code: '', password: '', hint: null, sent: null,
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
export function ConnectTelegramFields({ draft, onChange, disabled }: {
  draft: TelegramConnectDraft;
  onChange: (next: TelegramConnectDraft) => void;
  disabled: boolean;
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
