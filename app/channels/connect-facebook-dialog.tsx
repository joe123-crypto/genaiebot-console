'use client';

import { useId } from 'react';
import type { CookieInput } from '@/src/domains/facebook-cookies';

export type ConnectDraft = {
  name: string;
  /** Reconnecting an existing account: its name is not editable. */
  fixedName: boolean;
  mode: 'pair' | 'paste';
  cUser: string;
  xs: string;
  text: string;
};

export const EMPTY_CONNECT: ConnectDraft = { name: '', fixedName: false, mode: 'pair', cUser: '', xs: '', text: '' };

export function connectInput(draft: ConnectDraft): CookieInput {
  return draft.mode === 'pair' ? { kind: 'pair', cUser: draft.cUser, xs: draft.xs } : { kind: 'paste', text: draft.text };
}

/**
 * The Connect dialog's fields. Facebook has no sign-in API for this, so the
 * person signs in in their own browser and hands over that browser's session:
 * its `c_user` and `xs` cookies, or a cookie-extension export. The fields are
 * plain inputs with autocomplete off; nothing is remembered between openings.
 */
export function ConnectFacebookFields({ draft, onChange, disabled, hideName = false }: {
  draft: ConnectDraft;
  onChange: (next: ConnectDraft) => void;
  disabled: boolean;
  hideName?: boolean;
}) {
  const id = useId();
  const set = (patch: Partial<ConnectDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="facebook-connect">
      <ol className="facebook-connect-steps">
        <li>In Chrome, sign in at <strong>facebook.com</strong> as the account your bot should post as. Its language must be English.</li>
        <li>Press <kbd>F12</kbd>, open <strong>Application → Cookies → https://www.facebook.com</strong>, and copy the values of <code>c_user</code> and <code>xs</code>.</li>
        <li><strong>Close the tab without logging out.</strong> Logging out ends the session your bot would use.</li>
      </ol>

      {!hideName ? <div className="form-field">
        <label htmlFor={`${id}-name`}>Account name</label>
        <input id={`${id}-name`} className="modal-input" value={draft.name} disabled={disabled || draft.fixedName} maxLength={40}
          autoComplete="off" spellCheck={false} placeholder="shop1"
          onChange={(event) => set({ name: event.target.value.toLowerCase() })} />
        <span className="form-field-hint">Only you see this. Lowercase letters, digits, - and _.</span>
      </div> : null}

      {draft.mode === 'pair' ? (
        <>
          <div className="form-field">
            <label htmlFor={`${id}-c-user`}>c_user</label>
            <input id={`${id}-c-user`} className="modal-input" value={draft.cUser} disabled={disabled} inputMode="numeric"
              autoComplete="off" spellCheck={false} placeholder="100012345678901"
              onChange={(event) => set({ cUser: event.target.value })} />
          </div>
          <div className="form-field">
            <label htmlFor={`${id}-xs`}>xs</label>
            <input id={`${id}-xs`} className="modal-input" type="password" value={draft.xs} disabled={disabled}
              autoComplete="off" spellCheck={false}
              onChange={(event) => set({ xs: event.target.value })} />
          </div>
        </>
      ) : (
        <div className="form-field">
          <label htmlFor={`${id}-paste`}>Cookies</label>
          <textarea id={`${id}-paste`} className="modal-input" rows={5} value={draft.text} disabled={disabled}
            autoComplete="off" spellCheck={false} placeholder='c_user=…; xs=…   or a JSON export from a cookie extension'
            onChange={(event) => set({ text: event.target.value })} />
        </div>
      )}
      <button type="button" className="btn btn-sm facebook-connect-toggle" disabled={disabled}
        onClick={() => set({ mode: draft.mode === 'pair' ? 'paste' : 'pair' })}>
        {draft.mode === 'pair' ? 'Paste all cookies or an extension export instead' : 'Enter c_user and xs instead'}
      </button>

      <p className="card-note">Your bot will post as this account. The sign-in is kept on your bot only, never in the console.
        Facebook may ask the account to confirm a new sign-in; if Check later says it is signed out, reconnect it with fresh cookies.</p>
    </div>
  );
}
