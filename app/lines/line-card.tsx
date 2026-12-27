'use client';

import { PageNotice } from "@/app/_components/console-status";
import { StatusLabel } from "@/app/_components/status-label";
import { IconButton } from "@/app/_components/icon-button";
import { Trash2, Link2, MessageCircle, Pause, Play, Smartphone, Unplug } from "lucide-react";

import { InfoPopover } from '@/app/_components/info-popover';
import type { WhatsAppAccount } from '@/src/lib/account-types';
import type { LineSummary } from '@/src/domains/console';
import type { WriteGate } from '@/src/lib/write-capabilities';
import { lineStopped, type LineAvailability } from '@/src/domains/line-availability';
import { campaignTitle, plural } from '@/src/lib/format';
import { linkedNumberChange } from '@/src/domains/line-edit';
import { displayStamp } from '@/src/lib/timezone';
import { useDisplayTimezone } from '@/app/_components/timezone-context';

/**
 * One WhatsApp line, laid out like a Settings card: who it is and what state
 * it is in across the head, what it carries as a strip of counts, then one
 * row per thing the operator can do -- its WhatsApp login, and whether it
 * sends -- with the control on the right. Anything unusual is a callout under
 * the row it is about, and only while it is true.
 */
export function LineCard({
  id, account, line, state, countsKnown, unavailable, disabled, busy, configWrites, createGate, numberGate,
  linePending, onLink, onPause, onStart, onUnlink, onCreate, onSyncNumber, deleteGate, onDelete, onRecover,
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
  onRecover?: () => void;
}) {
  const displayZone = useDisplayTimezone();
  const blocked = disabled || !account || Boolean(account.pairingBy || account.deletionPending);
  const number = account?.number || line?.number || null;
  const pairing = Boolean(account?.pairingSessionId);
  const recovery = account?.recovery;
  const recoveryHint = recovery && recovery.state !== 'healthy' ? {
    retrying: 'The saved login is reconnecting. No queued advertisements are replayed.',
    cooldown: `Automatic recovery is cooling down.${recovery.nextRetryAt ? ` Next attempt: ${displayStamp(recovery.nextRetryAt, displayZone)}.` : ''}`,
    auth_required: 'WhatsApp ended this login. Use Link or Relink to scan a QR code with the account’s phone.',
    conflict: 'Another connection owns this WhatsApp session. Resolve the conflicting session before retrying.',
    compatibility_error: 'WhatsApp rejected the connection after a fresh version check. Review compatibility before retrying.',
    restricted: 'WhatsApp reported a restriction. Automated sending is held until the restriction has been reviewed.',
    unavailable: 'Recovery state could not be verified. Sending is held while the bot’s storage is checked.',
  }[recovery.state] : null;
  const recoveryBlocksStart = recovery && ['auth_required', 'restricted', 'unavailable'].includes(recovery.state) && recovery.operatorAction !== 'start';
  // A connected line with no pairing attempt has nothing to link: the control
  // is left out rather than shown and greyed.
  const canLink = !(account?.connected === true && !pairing);
  const linkLabel = pairing ? 'Continue linking' : account?.linked === false ? 'Link' : 'Relink';
  const count = (value: number | undefined) => (countsKnown ? value ?? 0 : '—');
  const mismatch = configWrites && line && account ? linkedNumberChange(line.number, account.number) : null;
  const unconfigured = configWrites && !line && account?.linked === true && account.number ? account.number : null;

  const loginHint = !account ? 'Live account state unavailable.'
    : unavailable ? 'Live status unavailable. Controls return when the gateway answers.'
    : pairing ? 'WhatsApp linking is in progress. Continue linking to see the QR code or connection progress.'
    : account.linked === false ? 'Not linked. Scan a QR code with the phone that holds this number.'
    : account.connected === true ? (account.number ? `Linked to WhatsApp as ${account.number}.` : 'Linked to WhatsApp.')
    : 'A login is saved but not connected. Check recovery status before replacing the login.';
  const sendingHint = !account ? 'Live account state unavailable.'
    : account.linked === false && !account.enabled ? 'Off. Link the line before it can send.'
    : account.enabled ? 'On. Posts its campaigns’ adverts and replies while connected.'
    : account.running === false ? 'Off. Nothing is sent; the saved login is kept.'
    : 'Stopping. Sends finish before the line pauses.';

  return (
    <article className="card section settings-card line-card" aria-label={`Account ${id}`} aria-busy={busy || undefined}>
      <div className="card-head section-head line-card-head">
        <div className="section-heading">
          <h2 className="card-title line-name">
            <Smartphone size={19} aria-hidden="true" />
            {number ?? id}
            {line?.isContact ? <span className="line-contact"><MessageCircle size={13} aria-hidden="true" />Contact line</span> : null}
            <InfoPopover label={`Line ${id}`}>A WhatsApp number your bot posts from. Counts show configured assignments; deliveries depend on connection and sending state.
              {account?.linkedBy ? ` Linked by ${account.linkedBy}.` : null}
            </InfoPopover>
          </h2>
          <p className="line-meta">
            {number ? <span>{id}</span> : <span>Number available after linking</span>}
            {account ? <span className="line-replies"><MessageCircle size={13} aria-hidden="true" />Auto-replies {account.repliesEnabled ? 'on' : 'off'}</span> : null}
          </p>
        </div>
        <div className="section-actions">
          {busy ? <span className="line-busy" role="status">Working…</span> : null}
          <StatusLabel className={`  ${state.tone}`}>{state.label}</StatusLabel>
        </div>
      </div>

      <div className="section-body">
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
        </p> : null}

        <div className="setting-row">
          <div className="setting-label">
            <span className="setting-name heading-with-info">WhatsApp login<InfoPopover label="WhatsApp login">{loginHint}</InfoPopover></span>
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
        {account?.startBlockedReason ? <PageNotice heading={`${id}: starting is blocked`}>{account.startBlockedReason}</PageNotice> : null}
        {recoveryHint && !unavailable ? (
          <PageNotice heading={`${id}: connection needs attention`} actions={onRecover && recovery && !["auth_required", "unavailable"].includes(recovery.state) && recovery.operatorAction !== "start" ? <button type="button" className="btn" disabled={blocked || pairing} onClick={onRecover}>{recovery.state === "restricted" ? "Review restriction" : "Retry connection"}</button> : undefined}>
            <p>{recoveryHint}</p>
            {recovery?.operatorAction === 'start' ? <p>Recovery review is recorded. A paused line stays paused until you choose Start.</p> : null}
          </PageNotice>
        ) : account?.hasError && !unavailable ? (
          <PageNotice heading={`${id}: connection error`}>The gateway reported a connection error. Refresh status to check recovery; replace the login only when authentication is invalid.</PageNotice>
        ) : null}

        <div className="setting-row">
          <div className="setting-label">
            <span className="setting-name heading-with-info">Sending<InfoPopover label="Sending">{sendingHint}</InfoPopover></span>
          </div>
          <div className="setting-control line-controls">
            {account?.enabled
              ? <button type="button" className="btn" disabled={blocked || pairing} onClick={onPause}><Pause size={15} aria-hidden="true" /> Pause</button>
              : <button type="button" className="btn" disabled={blocked || account?.linked !== true || Boolean(account?.startBlockedReason) || Boolean(recoveryBlocksStart) || pairing}
                  onClick={onStart}><Play size={15} aria-hidden="true" /> Start</button>}
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-label">
            <span className="setting-name heading-with-info">Delete line<InfoPopover label="Deleting a line">Permanently remove this line, its login and its bot assignments. You will review the consequences before deleting.</InfoPopover></span>
            {!deleteGate.allowed ? <span className="setting-hint">{deleteGate.reason}</span> : null}
          </div>
          <div className="setting-control line-controls">
            <IconButton type="button" label="Delete line" tooltip={(!deleteGate.allowed ? deleteGate.reason : account?.pairingBy || account?.pairingSessionId ? 'Wait for linking to finish or expire.' : undefined) ?? ("Delete line")} icon={Trash2} variant="danger" disabled={disabled || linePending || !deleteGate.allowed || Boolean(account?.pairingBy || account?.pairingSessionId)} onClick={onDelete} />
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
          <PageNotice heading={`${id}: advertised number differs`} actions={<button type="button" className="btn btn-sm" disabled={!numberGate.allowed || linePending || Boolean(account?.deletionPending)} title={numberGate.allowed ? undefined : numberGate.reason} onClick={() => onSyncNumber(line.number, mismatch)}>Use the linked number</button>}>
            <p>Adverts on this line give <strong>{line.number}</strong>, but WhatsApp reports <strong>{mismatch}</strong>.</p>
          </PageNotice>
        ) : null}
      </div>
    </article>
  );
}
