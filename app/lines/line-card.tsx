'use client';

import { Link2, MessageCircle, Pause, Play, Trash2, Unplug } from 'lucide-react';
import type { WhatsAppAccount } from '@/src/lib/account-types';
import type { LineSummary } from '@/src/domains/console';
import type { WriteGate } from '@/src/lib/write-capabilities';
import { lineStopped, type LineAvailability } from '@/src/domains/line-availability';
import { campaignTitle, plural } from '@/src/lib/format';
import { linkedNumberChange } from '@/src/domains/line-edit';

/**
 * One WhatsApp line, laid out like a Settings card: who it is and what state
 * it is in across the head, what it carries as a strip of counts, then one
 * row per thing the operator can do -- its WhatsApp login, and whether it
 * sends -- with the control on the right. Anything unusual is a callout under
 * the row it is about, and only while it is true.
 */
export function LineCard({
  id, account, line, state, countsKnown, unavailable, disabled, busy, configWrites, createGate, numberGate,
  linePending, onLink, onPause, onStart, onUnlink, onCreate, onSyncNumber, deleteGate, onDelete,
}: {
  id: string;
  account?: WhatsAppAccount;
  line?: LineSummary;
  state: LineAvailability;
  /** False while the configured counts could not be read: dashes, not zeros. */
  countsKnown: boolean;
  unavailable: boolean;
  /** The account controls as a whole: writes off, status unreadable, or another action running. */
  disabled: boolean;
  /** An action on this line is in flight. */
  busy: boolean;
  configWrites: boolean;
  createGate: WriteGate;
  numberGate: WriteGate;
  linePending: boolean;
  deleteGate: WriteGate;
  onDelete: () => void;
  onLink: () => void;
  onPause: () => void;
  onStart: () => void;
  onUnlink: () => void;
  onCreate: (number: string) => void;
  onSyncNumber: (from: string, to: string) => void;
}) {
  const blocked = disabled || !account || Boolean(account.pairingBy || account.deletionPending);
  const number = account?.number || line?.number || null;
  const pairing = Boolean(account?.pairingSessionId);
  // A connected line with no pairing attempt has nothing to link: the control
  // is left out rather than shown and greyed.
  const canLink = !(account?.connected === true && !pairing);
  const linkLabel = pairing ? 'Continue linking' : account?.linked === false ? 'Link' : 'Relink';
  const count = (value: number | undefined) => (countsKnown ? value ?? 0 : '—');
  const mismatch = configWrites && line && account ? linkedNumberChange(line.number, account.number) : null;
  const unconfigured = configWrites && !line && account?.linked === true && account.number ? account.number : null;

  const loginHint = !account ? 'Live account state unavailable.'
    : unavailable ? 'Live status unavailable. Controls return when the gateway answers.'
    : pairing ? 'A QR code is waiting to be scanned. Continue linking to show it again.'
    : account.linked === false ? 'Not linked. Scan a QR code with the phone that holds this number.'
    : account.connected === true ? (account.number ? `Linked to WhatsApp as ${account.number}.` : 'Linked to WhatsApp.')
    : 'A login is saved but not connected. Relink with a new QR code if it no longer works.';
  const sendingHint = !account ? 'Live account state unavailable.'
    : account.linked === false && !account.enabled ? 'Off. Link the line before it can send.'
    : account.enabled ? 'On. Posts its campaigns’ adverts and replies while connected.'
    : account.running === false ? 'Off. Nothing is sent; the saved login is kept.'
    : 'Stopping. Sends finish before the line pauses.';

  return (
    <article className="card section settings-card line-card" aria-label={`Account ${id}`} aria-busy={busy || undefined}>
      <div className="card-head section-head line-card-head">
        <span className="line-avatar" aria-hidden="true"><MessageCircle size={18} /></span>
        <div className="section-heading">
          <h2 className="card-title line-name">
            {id}
            {line?.isContact ? <span className="pill pill-info">Contact line</span> : null}
          </h2>
          <p className="line-meta">
            {number ? <span className="line-number">{number}</span> : <span>Number available after linking</span>}
            {account ? <span>Auto-replies {account.repliesEnabled ? 'on' : 'off'}</span> : null}
          </p>
        </div>
        <div className="section-actions">
          {busy ? <span className="line-busy" role="status">Working…</span> : null}
          <span className={`pill pill-dot ${state.tone}`}>{state.label}</span>
        </div>
      </div>

      <div className="section-body">
        {account?.linkedBy ? <p className="card-note account-linked-by">Linked by {account.linkedBy}</p> : null}
        {account?.pairingBy ? <p className="card-note" role="status">{account.pairingBy} is linking this line right now.</p> : null}
        <dl className="line-stats">
          <div><dt>Groups</dt><dd>{count(line?.groupCount)}</dd></div>
          <div><dt>Advertising</dt><dd>{count(line?.advertisingCount)}</dd></div>
          <div><dt>Campaigns</dt><dd>{count(line?.campaignCount)}</dd></div>
        </dl>
        {line?.promos.length ? (
          <div className="tag-row line-campaigns" aria-label="Campaigns on this line">
            {line.promos.map((promo) => (
              <span className={`tag${promo.off ? ' tag-off' : ''}`} key={promo.slug}>{campaignTitle(promo.slug)} · {promo.count}</span>
            ))}
          </div>
        ) : null}

        {lineStopped(state) && countsKnown && line?.groupCount ? <p className="card-note line-off-note">
          Not posting: {plural(line.groupCount, 'group')} on this line {line.groupCount === 1 ? 'gets' : 'get'} nothing
          until it is {state.standing === 'unlinked' ? 'linked' : 'started'}.
        </p> : state.standing === 'unknown' ? <p className="card-note">Counts show configured assignments; deliveries depend on connection and account state.</p>
          : <p className="card-note">Counts show configured assignments.</p>}

        <div className="setting-row">
          <div className="setting-label">
            <span className="setting-name">WhatsApp login</span>
            <span className="setting-hint">{loginHint}</span>
          </div>
          <div className="setting-control line-controls">
            {canLink ? (
              <button type="button" className="btn" disabled={blocked || Boolean(account?.startBlockedReason)}
                onClick={onLink}><Link2 size={15} aria-hidden="true" />{linkLabel}</button>
            ) : null}
            {account?.linked !== false ? (
              <button type="button" className="btn btn-danger-quiet" disabled={blocked || pairing}
                onClick={onUnlink}><Unplug size={15} aria-hidden="true" /> Unlink</button>
            ) : null}
          </div>
        </div>
        {account?.startBlockedReason ? <p className="setting-callout is-warning">{account.startBlockedReason}</p> : null}
        {account?.hasError && !unavailable ? (
          <p className="setting-callout is-warning">The gateway reported a connection error. Relink with a QR code if the saved login is no longer valid.</p>
        ) : null}

        <div className="setting-row">
          <div className="setting-label">
            <span className="setting-name">Sending</span>
            <span className="setting-hint">{sendingHint}</span>
          </div>
          <div className="setting-control line-controls">
            {account?.enabled
              ? <button type="button" className="btn" disabled={blocked || pairing} onClick={onPause}><Pause size={15} aria-hidden="true" /> Pause</button>
              : <button type="button" className="btn" disabled={blocked || account?.linked !== true || Boolean(account?.startBlockedReason) || pairing}
                  onClick={onStart}><Play size={15} aria-hidden="true" /> Start</button>}
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-label">
            <span className="setting-name">Delete line</span>
            <span className="setting-hint">Permanently remove this line, its login and its bot assignments.</span>
            {!deleteGate.allowed ? <span className="setting-hint">{deleteGate.reason}</span> : null}
          </div>
          <div className="setting-control line-controls">
            <button type="button" className="btn btn-danger-quiet"
              disabled={disabled || linePending || !deleteGate.allowed || Boolean(account?.pairingBy || account?.pairingSessionId)}
              title={!deleteGate.allowed ? deleteGate.reason : account?.pairingBy || account?.pairingSessionId ? 'Wait for linking to finish or expire.' : undefined}
              onClick={onDelete}><Trash2 size={15} aria-hidden="true" /> Delete line</button>
          </div>
        </div>

        {unconfigured ? (
          <div className="setting-callout line-callout">
            <p>This line is linked, but it is not in the bot&apos;s configuration yet, so no group or campaign can use it.</p>
            <button type="button" className="btn btn-sm" disabled={!createGate.allowed || linePending || Boolean(account?.deletionPending)}
              title={createGate.allowed ? undefined : createGate.reason}
              onClick={() => onCreate(unconfigured)}>Add this line to the configuration</button>
          </div>
        ) : null}
        {mismatch && line ? (
          <div className="setting-callout is-warning line-callout">
            <p>Adverts on this line give <strong>{line.number}</strong>, but WhatsApp reports <strong>{mismatch}</strong>.</p>
            <button type="button" className="btn btn-sm" disabled={!numberGate.allowed || linePending || Boolean(account?.deletionPending)}
              title={numberGate.allowed ? undefined : numberGate.reason}
              onClick={() => onSyncNumber(line.number, mismatch)}>Use the linked number</button>
          </div>
        ) : null}
      </div>
    </article>
  );
}
