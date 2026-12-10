"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { joinGroupAction } from "@/app/groups/join-actions";
import { canJoinOnLine, groupInviteCode, groupJoinDetails, groupJoinMessage, type GroupJoinResult } from "@/src/domains/group-join";
import type { WhatsAppAccount } from "@/src/lib/account-types";
import type { WriteGate } from "@/src/lib/write-capabilities";
import { usePolling } from "@/app/_components/use-polling";
import { InfoPopover } from "@/app/_components/info-popover";

function JoinGroupDialog({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [accounts, setAccounts] = useState<WhatsAppAccount[] | null>(null);
  const [account, setAccount] = useState("");
  const [invite, setInvite] = useState("");
  const [statusError, setStatusError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<GroupJoinResult | null>(null);
  const attempt = useRef<{ input: string; id: string } | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  const initializedSelection = useRef(false);
  const statusRead = useRef(0);
  useEffect(() => {
    mounted.current = true;
    dialog.current?.showModal();
    return () => { mounted.current = false; };
  }, []);
  const read = useCallback(async () => {
    const revision = ++statusRead.current;
    try {
      const response = await fetch("/api/accounts", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      const value = await response.json();
      if (!response.ok || !Array.isArray(value.accounts)) throw new Error();
      if (!mounted.current || revision !== statusRead.current || busy.current) return;
      const eligible = (value.accounts as WhatsAppAccount[]).filter(canJoinOnLine);
      setAccounts(eligible);
      const initial = !initializedSelection.current;
      initializedSelection.current = true;
      setAccount(previous => eligible.some(line => line.id === previous) ? previous : initial && eligible.length === 1 ? eligible[0].id : "");
      setStatusError(null);
    } catch {
      if (mounted.current && revision === statusRead.current && !busy.current) {
        setAccounts(null);
        setStatusError("Line status unavailable.");
      }
    }
  }, []);
  usePolling(read, 15_000, !pending && !result);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy.current || result || !accounts?.some(line => line.id === account) || !groupInviteCode(invite)) return;
    busy.current = true;
    setPending(true);
    setError(null);
    const input = `${account}:${groupInviteCode(invite)}`;
    if (attempt.current?.input !== input) attempt.current = { input, id: crypto.randomUUID() };
    const requestId = attempt.current.id;
    try {
      const outcome = await joinGroupAction(account, invite, requestId);
      if (!mounted.current) return;
      if (outcome.ok) setResult(outcome.result);
      else {
        // A confirmed refusal is safe to correct and submit as a new attempt.
        // Ambiguous transport outcomes instead end the flow as unconfirmed.
        attempt.current = null;
        setError(outcome.detail);
      }
    } catch {
      if (mounted.current) setResult({ account, requestId, state: "unconfirmed", jid: null });
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }
  return <dialog ref={dialog} className="modal join-group-dialog" aria-labelledby={`${id}-title`}
    onCancel={event => { event.preventDefault(); if (!busy.current) close(); }}>
    <form onSubmit={submit}>
      <div className="heading-with-info">
        <h2 className="modal-title" id={`${id}-title`}>Join group</h2>
        <InfoPopover label="Joining groups">The selected number requests membership. If admin approval is required, the group will appear after approval and discovery.</InfoPopover>
      </div>
      {result ? <div className="join-group-result heading-with-info">
        <p role="status">{groupJoinMessage(result.state)}</p>
        <InfoPopover label="Join result">{groupJoinDetails(result.state)}</InfoPopover>
      </div> : <>
        <div className="join-group-field">
          <div className="heading-with-info">
            <label className="modal-label" htmlFor={`${id}-line`}>WhatsApp line</label>
            <InfoPopover label="WhatsApp line">Only active, connected lines are available. The number on the selected line will join the group.</InfoPopover>
          </div>
          <select className="modal-input" id={`${id}-line`} value={account} onChange={event => setAccount(event.target.value)} disabled={pending || !accounts?.length} required>
            <option value="">Select line</option>
            {accounts?.map(line => <option key={line.id} value={line.id}>{line.id}{line.number ? ` · ${line.number}` : ""}</option>)}
          </select>
        </div>
        {statusError ? <div role="alert"><p>{statusError}</p><button type="button" className="btn" onClick={() => void read()}>Refresh</button></div>
          : accounts === null ? <p role="status">Loading lines…</p>
          : accounts.length === 0 ? <p>No active lines. <Link href="/channels">Manage lines</Link></p> : null}
        <div className="join-group-field">
          <div className="heading-with-info">
            <label className="modal-label" htmlFor={`${id}-invite`}>Invite link</label>
            <InfoPopover label="Invite link">Paste a https://chat.whatsapp.com/ group invite link. Group IDs (JIDs) cannot be used to join.</InfoPopover>
          </div>
          <input className="modal-input" id={`${id}-invite`} type="url" value={invite} onChange={event => setInvite(event.target.value)}
            placeholder="https://chat.whatsapp.com/…" maxLength={1024} disabled={pending} required autoComplete="off" />
        </div>
        {invite && !groupInviteCode(invite) ? <p className="field-error">Enter a valid WhatsApp invite link.</p> : null}
        {error ? <p className="modal-error" role="alert">{error}</p> : null}
      </>}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={close} disabled={pending}>{result ? "Close" : "Cancel"}</button>
        {!result ? <button type="submit" className="btn btn-primary" disabled={pending || Boolean(statusError) || !accounts?.some(line => line.id === account) || !groupInviteCode(invite)}>
          {pending ? "Joining…" : "Join group"}
        </button> : null}
      </div>
    </form>
  </dialog>;
}

export function JoinGroup({ gate }: { gate: WriteGate }) {
  const [open, setOpen] = useState(false);
  return <div className="join-group-control">
    <button type="button" className="btn btn-primary" disabled={!gate.allowed} aria-haspopup="dialog"
      title={gate.allowed ? undefined : gate.reason} onClick={() => setOpen(true)}>Join group</button>
    {!gate.allowed ? <InfoPopover label="Joining groups">{gate.reason}</InfoPopover> : null}
    {open ? <JoinGroupDialog close={() => setOpen(false)} /> : null}
  </div>;
}
