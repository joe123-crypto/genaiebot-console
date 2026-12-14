"use client";

import { PageNotice } from "@/app/_components/console-status";
import { InfoPopover } from "@/app/_components/info-popover";

import { IconButton } from "@/app/_components/icon-button";
import { Trash2, Copy, Save, Link2 } from "lucide-react";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Section } from "@/app/_components/ui";
import { ConfirmDialog } from "@/app/_components/confirm-dialog";
import { useDisplayTimezone } from "@/app/_components/timezone-context";
import {
  AREAS, AREA_HINTS, AREA_LABELS, MAX_MEMBERS, PRESETS, canManage, presetOf, roleLabel,
  type Access, type Area, type Level, type PresetName, type Role,
} from "@/src/domains/workspace-access";
import type { InviteSummary, Person } from "@/src/lib/workspace-members";
import {
  createInviteAction, leaveWorkspaceAction, removeMemberAction, revokeInviteAction, setMemberAccessAction,
  setMemberRoleAction, transferOwnershipAction,
} from "@/app/members/actions";

type Pending =
  | { kind: "remove"; person: Person }
  | { kind: "transfer"; person: Person }
  | { kind: "role"; person: Person; role: "admin" | "member" }
  | { kind: "leave" };

function when(at: string | null, zone: string) {
  return at ? new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: zone }).format(new Date(at)) : null;
}

function AccessPicker({ access, onChange, disabled, name }: {
  access: Access; onChange: (access: Access) => void; disabled?: boolean; name: string;
}) {
  const preset = presetOf(access);
  return <div className="member-access">
    <label className="member-preset">
      <span>Preset</span>
      <select value={preset ?? "custom"} disabled={disabled}
        onChange={(event) => { const next = event.target.value as PresetName | "custom"; if (next !== "custom") onChange(PRESETS[next].access); }}>
        {(Object.keys(PRESETS) as PresetName[]).map((key) => <option key={key} value={key}>{PRESETS[key].label}</option>)}
        {preset ? null : <option value="custom">Custom</option>}
      </select>
    </label>
    <fieldset className="member-areas" disabled={disabled}>
      <legend className="visually-hidden">What {name} can change</legend>
      {AREAS.map((area: Area) => <label key={area} className="member-area" title={AREA_HINTS[area]}>
        <span>{AREA_LABELS[area]}</span>
        <select value={access[area]} aria-label={`${AREA_LABELS[area]} for ${name}`}
          onChange={(event) => onChange({ ...access, [area]: event.target.value as Level })}>
          <option value="read">View</option>
          <option value="write">Change</option>
        </select>
      </label>)}
    </fieldset>
  </div>;
}

function summary(access: Access) {
  const writes = AREAS.filter((area) => access[area] === "write");
  if (writes.length === AREAS.length) return "Can change everything";
  if (!writes.length) return "View only";
  return `Can change ${writes.map((area) => AREA_LABELS[area].toLowerCase()).join(", ")}`;
}

export function MembersManager({ self, viewerRole, workspaceName, people, invites }: {
  self: string; viewerRole: Role; workspaceName: string; people: Person[]; invites: InviteSummary[] | null;
}) {
  const router = useRouter();
  const zone = useDisplayTimezone();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [dialogError, setDialogError] = useState<{ detail: string } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Access>>({});
  const [inviteRole, setInviteRole] = useState<"member" | "admin">("member");
  const [inviteAccess, setInviteAccess] = useState<Access>(PRESETS.editor.access);
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const manager = viewerRole === "owner" || viewerRole === "admin";
  const actor = { role: viewerRole };
  const seatsTaken = people.length + (invites?.length ?? 0);

  function act(work: () => Promise<{ ok: boolean; detail?: string }>, done?: string, inDialog = false) {
    start(async () => {
      setError(null); setNotice(null); setDialogError(null);
      const outcome = await work();
      if (!outcome.ok) {
        const detail = outcome.detail ?? "Nothing was changed.";
        if (inDialog) setDialogError({ detail }); else setError(detail);
        return;
      }
      setPending(null);
      if (done) setNotice(done);
      router.refresh();
    });
  }

  function confirm() {
    if (!pending) return;
    if (pending.kind === "leave") {
      start(async () => {
        setDialogError(null);
        const outcome = await leaveWorkspaceAction();
        // A full load: every page this browser has is of the workspace just left.
        if (outcome.ok) window.location.assign("/");
        else setDialogError({ detail: outcome.detail });
      });
      return;
    }
    const { person } = pending;
    if (pending.kind === "remove") act(() => removeMemberAction(person.uid), `${person.name} was removed.`, true);
    if (pending.kind === "transfer") act(() => transferOwnershipAction(person.uid), `${person.name} now owns this workspace.`, true);
    if (pending.kind === "role") act(() => setMemberRoleAction(person.uid, pending.role), `${person.name} is now ${pending.role === "admin" ? "an admin" : "a member"}.`, true);
  }

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setNotice("Invite link copied."); }
    catch { setNotice("Copy the link from the box above."); }
  }

  return <div className="members-page">
    {error ? <PageNotice heading="Member action failed" tone="error">{error}</PageNotice> : null}
    {notice ? <PageNotice heading="Workspace updated" tone="success">{notice}</PageNotice> : null}

    <Section title={`People (${people.length} of ${MAX_MEMBERS})`} className="settings-card">
      <ul className="member-list">
        {people.map((person) => {
          const draft = drafts[person.uid];
          const editable = manager && person.role === "member" && canManage(actor, person) && person.uid !== self;
          const changed = draft && AREAS.some((area) => draft[area] !== person.access[area]);
          return <li key={person.uid} className="member-row">
            <div className="member-who">
              <span className="member-name">{person.name}{person.uid === self ? " (you)" : ""}</span>
              <span className="member-email">{person.email}</span>
              <span className="member-meta">
                <span className={`inline-meta ${person.role === "member" ? "" : "pill-info"}`}>{roleLabel(person.role)}</span>
                {when(person.joinedAt, zone) ? <span>{person.role === "owner" ? "Created" : "Joined"} {when(person.joinedAt, zone)}</span> : null}
              </span>
            </div>
            <div className="member-control">
              {editable ? <>
                <AccessPicker name={person.name} access={draft ?? person.access} disabled={busy}
                  onChange={(access) => setDrafts((all) => ({ ...all, [person.uid]: access }))} />
                {changed ? <div className="member-save">
                  <IconButton type="button" label="Save access" tooltip={`Save access for ${person.name}`} icon={Save} variant="primary" disabled={busy}
                    onClick={() => act(async () => {
                      const outcome = await setMemberAccessAction(person.uid, draft);
                      if (outcome.ok) setDrafts(({ [person.uid]: _, ...rest }) => rest);
                      return outcome;
                    }, `${person.name}'s access was saved.`)} />
                  <button type="button" className="btn" disabled={busy}
                    onClick={() => setDrafts(({ [person.uid]: _, ...rest }) => rest)}>Cancel</button>
                </div> : null}
              </> : <span className="member-summary">{summary(person.access)}</span>}
              <div className="member-actions">
                {viewerRole === "owner" && person.role !== "owner" ? <>
                  <button type="button" className="btn btn-sm" disabled={busy}
                    onClick={() => setPending({ kind: "role", person, role: person.role === "admin" ? "member" : "admin" })}>
                    {person.role === "admin" ? "Make member" : "Make admin"}
                  </button>
                  <button type="button" className="btn btn-sm" disabled={busy}
                    onClick={() => setPending({ kind: "transfer", person })}>Make owner</button>
                </> : null}
                {manager && canManage(actor, person) && person.uid !== self ? (
                  <IconButton type="button" label="Remove" tooltip="Remove" icon={Trash2} variant="danger" disabled={busy} onClick={() => setPending({ kind: "remove", person })} />
                ) : null}
              </div>
            </div>
          </li>;
        })}
      </ul>
    </Section>

    {manager ? <Section title="Invite someone" className="settings-card"
      description="Create a link to share. It works once, for seven days, for whoever opens it signed in with Google. They can see everything in this workspace; the access you choose controls what they can change.">
      <div className="member-invite">
        {viewerRole === "owner" ? <label className="member-preset">
          <span>Role</span>
          <select value={inviteRole} onChange={(event) => setInviteRole(event.target.value as "member" | "admin")} disabled={busy}>
            <option value="member">Member</option>
            <option value="admin">Admin: can also manage people</option>
          </select>
        </label> : null}
        {inviteRole === "member" ? <AccessPicker name="the new member" access={inviteAccess} onChange={setInviteAccess} disabled={busy} /> : null}
        <div className="member-save">
          <button type="button" className="btn btn-primary" disabled={busy || seatsTaken >= MAX_MEMBERS}
            onClick={() => start(async () => {
              setError(null); setNotice(null);
              const outcome = await createInviteAction(inviteRole, inviteAccess);
              if (!outcome.ok) { setError(outcome.detail); return; }
              if ("token" in outcome) setLink({ url: `${window.location.origin}/join/${outcome.token}`, expiresAt: outcome.expiresAt });
              router.refresh();
            })}><Link2 size={14} aria-hidden /> Create invite link</button>
          {seatsTaken >= MAX_MEMBERS ? <span className="setting-hint">Every seat is taken or held by an open link.</span> : null}
        </div>
        {link ? <div className="member-link">
          <input readOnly value={link.url} aria-label="Invite link" onFocus={(event) => event.currentTarget.select()} />
          <IconButton type="button" label="Copy" tooltip="Copy" icon={Copy} onClick={() => copy(link.url)} />
          <span className="setting-hint">Shown once. Expires {when(link.expiresAt, zone)}.</span>
        </div> : null}
      </div>
      {invites === null ? <p className="setting-hint">Open invite links could not be loaded.</p>
        : invites.length ? <ul className="member-list">
          {invites.map((invite) => <li key={invite.id} className="member-row">
            <div className="member-who">
              <span className="member-name">Open link from {invite.createdByName}</span>
              <span className="member-meta"><span className="inline-meta">{roleLabel(invite.role)}</span>
                {invite.role === "member" ? <span>{summary(invite.access)}</span> : null}
                {when(invite.expiresAt, zone) ? <span>Expires {when(invite.expiresAt, zone)}</span> : null}</span>
            </div>
            <div className="member-actions">
              <button type="button" className="btn btn-sm" disabled={busy}
                onClick={() => act(() => revokeInviteAction(invite.id), "The invite link was withdrawn.")}>Withdraw</button>
            </div>
          </li>)}
        </ul> : null}
    </Section> : null}

    {viewerRole !== "owner" ? <Section title="Leave this workspace" className="settings-card">
      <div className="setting-row">
        <div className="setting-label">
          <div className="heading-with-info"><h3 className="setting-name">Leave {workspaceName}</h3><InfoPopover label="Leave">You go back to the workspace you were in before you joined, or to a new empty one.
            What you made here stays here.</InfoPopover></div>

        </div>
        <div className="setting-control"><button type="button" className="btn btn-danger" disabled={busy}
          onClick={() => setPending({ kind: "leave" })}>Leave</button></div>
      </div>
    </Section> : null}

    {pending ? <ConfirmDialog
      title={pending.kind === "leave" ? `Leave ${workspaceName}?` : pending.kind === "remove" ? `Remove ${pending.person.name}?`
        : pending.kind === "transfer" ? `Make ${pending.person.name} the owner?` : pending.role === "admin" ? `Make ${pending.person.name} an admin?` : `Make ${pending.person.name} a member?`}
      confirmLabel={pending.kind === "leave" ? "Leave" : pending.kind === "remove" ? "Remove" : pending.kind === "transfer" ? "Make owner" : "Change role"}
      pendingLabel="Working…" danger={pending.kind === "leave" || pending.kind === "remove" || pending.kind === "transfer"}
      pending={busy} error={dialogError} onConfirm={confirm} onClose={() => { setPending(null); setDialogError(null); }}>
      {pending.kind === "leave" ? <p>You will no longer see this workspace. Campaigns and lines you added stay with it.</p>
        : pending.kind === "remove" ? <p>{pending.person.name} loses access the next time they load a page. Any WhatsApp number they
          linked stays linked to this workspace&apos;s bot until someone unlinks it on the WhatsApp lines page.</p>
        : pending.kind === "transfer" ? <p>{pending.person.name} will own this workspace and its bot, and be the only one who can delete
          them. You stay on as an admin.</p>
        : pending.role === "admin" ? <p>Admins can change everything and invite, change and remove members.</p>
        : <p>They keep being able to change everything until you narrow their access.</p>}
    </ConfirmDialog> : null}
  </div>;
}
