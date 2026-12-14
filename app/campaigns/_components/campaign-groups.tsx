"use client";

import { PageNotice } from "@/app/_components/console-status";
import { InfoPopover } from "@/app/_components/info-popover";

import { IconButton } from "@/app/_components/icon-button";
import { StatusLabel } from "@/app/_components/status-label";
import { RotateCcw, Plus, Pause, Play, Trash2, X } from "lucide-react";
import { PaginatedPicker } from "@/app/_components/paginated-picker";
import { notifyLiveChange } from "@/app/_components/use-live";

import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";

import { applyCampaignGroupsAction, type ApplyGroupsOutcome } from "@/app/campaigns/actions";
import { botDayLabel, groupLabel, plural, shortJid } from "@/src/lib/format";
import {
  draftedJids, emptyGroupDraft, groupDraftKey, hasGroupDraft, isPausedInDraft, parseGroupDraft,
  reconcileGroupDraft, togglePause, withoutJids,
  type CampaignGroupDraft, type CampaignGroupRow, type KnownCampaignGroup,
} from "@/src/lib/campaign-group-draft";
import type { WriteGate } from "@/src/lib/write-capabilities";
import { useLineAvailability } from "@/app/_components/use-line-availability";
import { StoppedLinesNotice } from "@/app/_components/line-notice";
import { groupLine, lineNote, lineReason, lineStopped } from "@/src/domains/line-availability";
import { ChannelBadge } from "@/app/_components/channel-badge";
import { isSideChannelGroupId } from "@/src/domains/group-id";

type Props = {
  slug: string;
  liveGroups: CampaignGroupRow[];
  knownGroups: KnownCampaignGroup[];
  loadChoices?: (jids?: string[]) => Promise<KnownCampaignGroup[]>;
  variantCount: number;
  pagedChoices?: boolean;
  partialMembership?: boolean;
  /** Failed reads are not evidence that a group disappeared. */
  membershipAvailable?: boolean;
  membershipLoaded?: boolean;
  previewAvailable?: boolean;
  /** Absent while the console is read-only: the draft then stays a browser
   *  scratchpad, as it always was. Present, it decides whether Apply is armed. */
  gate?: WriteGate;
};

type ApplyFailure = Extract<ApplyGroupsOutcome, { ok: false }>;

type BrowserDraft = { draft: CampaignGroupDraft; raw: string | null; invalid: boolean };
const INVALID_DRAFT_NOTICE = "The saved group draft could not be read. Showing the latest live groups instead.";
const EXTERNAL_DRAFT_NOTICE = "Draft updated from another tab.";

function decodeBrowserDraft(raw: string | null): BrowserDraft {
  try {
    return { raw, draft: raw === null ? emptyGroupDraft() : parseGroupDraft(raw), invalid: false };
  } catch {
    return { raw, draft: emptyGroupDraft(), invalid: true };
  }
}

function RemoveGroupDialog({ group, close, confirm, fallbackFocus }: {
  group: Pick<KnownCampaignGroup, "jid" | "name">;
  close: () => void;
  confirm: () => void;
  fallbackFocus: RefObject<HTMLButtonElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    element?.showModal();
    cancel.current?.focus();
    return () => {
      element?.close();
      if (previous?.isConnected) previous.focus();
      else fallbackFocus.current?.focus();
    };
  }, [fallbackFocus]);

  return (
    <dialog ref={dialog} className="campaign-group-dialog" role="alertdialog"
      aria-labelledby={`${id}-title`} aria-describedby={`${id}-help`}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <h2 className="modal-title" id={`${id}-title`}>Remove group from campaign?</h2>
      <p className="modal-body" id={`${id}-help`}>
        <strong>{groupLabel(group)}</strong> ({shortJid(group.jid)}) will be removed from this campaign’s browser draft.
        {" "}You can add it again later.
      </p>
      <div className="modal-actions">
        <button ref={cancel} type="button" className="btn" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-danger" onClick={confirm}>Remove group</button>
      </div>
    </dialog>
  );
}

function AddGroupsDialog({ groups, close, add }: {
  groups: KnownCampaignGroup[];
  close: () => void;
  add: (jids: string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const id = useId();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const available = new Set(groups.map((group) => group.jid));
  const validSelection = selected.filter((jid) => available.has(jid));
  const query = search.trim().toLowerCase();
  const matches = groups.filter((group) =>
    `${groupLabel(group)} ${group.jid} ${group.account}`.toLowerCase().includes(query));

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    element?.showModal();
    searchInput.current?.focus();
    return () => { element?.close(); previous?.focus(); };
  }, []);

  return (
    <dialog ref={dialog} className="campaign-group-dialog" aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-help`} onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="campaign-group-dialog-head">
        <h2 className="modal-title" id={`${id}-title`}>Add groups</h2>
        <button type="button" className="row-action" aria-label="Close add groups" onClick={close}>
          <X size={18} aria-hidden />
        </button>
      </div>
      <p className="modal-body" id={`${id}-help`}>Choose active groups from the Groups list to add to this campaign’s browser draft.</p>
      <label className="modal-label" htmlFor={`${id}-search`}>Search by group name, ID or line</label>
      <input ref={searchInput} id={`${id}-search`} className="modal-input" type="search" value={search}
        onChange={(event) => setSearch(event.target.value)} placeholder="Search groups…" />
      <div className="campaign-group-options" role="group" aria-label="Available groups">
        {matches.map((group) => (
          <label key={group.jid} className="campaign-group-option">
            <input type="checkbox" checked={validSelection.includes(group.jid)} onChange={(event) => {
              setSelected(event.target.checked ? [...validSelection, group.jid] : validSelection.filter((jid) => jid !== group.jid));
            }} />
            <span>
              <span className="cell-strong group-name-line">{groupLabel(group)}{isSideChannelGroupId(group.jid) ? <ChannelBadge jid={group.jid} /> : null}</span>
              <span className="cell-mono">{shortJid(group.jid)} · {group.account}</span>
            </span>
          </label>
        ))}
        {matches.length === 0 ? <p className="empty">{groups.length === 0
          ? "No active groups available to add."
          : "No groups match your search."}</p> : null}
      </div>
      <div className="campaign-group-dialog-footer">
        <span className="card-note" role="status">{validSelection.length} selected</span>
        <div className="campaign-group-actions">
          <button type="button" className="btn" onClick={close}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={validSelection.length === 0}
            onClick={() => { add(validSelection); close(); }}>Add selected</button>
        </div>
      </div>
    </dialog>
  );
}

export const APPLY_EXPLAINER =
  "The bot checks every change before it makes any of them. They take effect from the campaign’s next run; a run already under way keeps what it started with.";

/** Why this campaign is not posting to a group today, and when it will.
 *
 *  The groups table answers "who is held back here"; this screen answers the
 *  narrower question an operator has while looking at one campaign: when does
 *  THIS one reach THAT group again. A bot without the look-ahead sends no day,
 *  and the pill falls back to naming who has the posts instead.
 *
 *  A group that has had all of today's posts is a different answer: nothing
 *  reaches it again today, so there is no turn to date. */
function atCapTitle(live: CampaignGroupRow) {
  if (live.capRemaining === 0) {
    return live.postsToday === undefined
      ? "the group has had all of today's posts"
      : `the group has had all ${live.postsToday} of today's posts`;
  }
  const today = `today's posts go to ${live.allowedToday.join(", ")}`;
  const when = live.nextDay ? botDayLabel(live.nextDay) : null;
  return when ? `${today} — this campaign posts here again on ${when}` : today;
}

function draftSummary(draft: CampaignGroupDraft) {
  return [
    [draft.added.length, "added"], [draft.removed.length, "removed"],
    [draft.paused.length, "paused"], [draft.resumed?.length ?? 0, "resumed"],
  ].filter(([count]) => Number(count) > 0).map(([count, what]) => `${count} ${what}`).join(" · ");
}

function ApplyDialog({ draft, warning, close, confirm }: {
  draft: CampaignGroupDraft;
  warning?: string;
  close: () => void;
  confirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    element?.showModal();
    cancel.current?.focus();
    return () => { element?.close(); if (previous?.isConnected) previous.focus(); };
  }, []);

  return (
    <dialog ref={dialog} className="campaign-group-dialog" role="alertdialog"
      aria-labelledby={`${id}-title`} aria-describedby={`${id}-help`}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <h2 className="modal-title" id={`${id}-title`}>Apply changes to the bot?</h2>
      <p className="modal-body" id={`${id}-help`}>
        {plural(draftedJids(draft).length, "group")} will change for this campaign: {draftSummary(draft)}.
        {" "}{APPLY_EXPLAINER}
      </p>
      {warning ? <p className="modal-warning">{warning}</p> : null}
      <div className="modal-actions">
        <button ref={cancel} type="button" className="btn" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={confirm}>Apply changes</button>
      </div>
    </dialog>
  );
}

// A campaign change must remount storage state, even when a caller reuses this component.
export function CampaignGroups(props: Props) {
  return <CampaignGroupEditor key={props.slug} {...props} />;
}

function CampaignGroupEditor({ slug, liveGroups, knownGroups: initialKnownGroups, loadChoices, variantCount, gate, pagedChoices = false, partialMembership = false,
  membershipAvailable = true, membershipLoaded = true, previewAvailable = true }: Props) {
  const id = useId();
  const key = groupDraftKey(slug);
  // Keep the observed storage value with its draft: even a pending effect from
  // an older render must compare against the value that render actually read.
  const [snapshot, setSnapshot] = useState<BrowserDraft | null>(null);
  const draft = snapshot?.draft ?? null;
  const [open, setOpen] = useState(false);
  const [removeJid, setRemoveJid] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [applying, setApplying] = useState(false);
  const [failure, setFailure] = useState<ApplyFailure | null>(null);
  const [choices, setChoices] = useState<KnownCampaignGroup[]>([]);
  const [choicesLoading, setChoicesLoading] = useState(false);
  /** The gateway's view of each WhatsApp line. A group's cap and pause come
   *  from the bot; whether its line is posting at all does not, and this table
   *  used to print a green "Posts" without it. */
  const availability = useLineAvailability();
  const [lookup, setLookup] = useState<{ source: KnownCampaignGroup[]; key: string; groups: KnownCampaignGroup[] } | null>(null);
  const additionsKey = draft?.added.join(",") ?? "";
  const missingAdditions = (draft?.added ?? []).filter((jid) => !initialKnownGroups.some((group) => group.jid === jid) && !choices.some((group) => group.jid === jid));
  const additionsChecked = !loadChoices || missingAdditions.length === 0 ||
    (lookup?.source === initialKnownGroups && lookup.key === additionsKey);
  const knownGroups = useMemo(() => {
    if (!loadChoices) return initialKnownGroups;
    const result = new Map(choices.map((group) => [group.jid, group]));
    if (lookup?.source === initialKnownGroups) {
      for (const jid of lookup.key.split(",")) result.delete(jid);
      for (const group of lookup.groups) result.set(group.jid, group);
    }
    for (const group of initialKnownGroups) result.set(group.jid, group);
    return [...result.values()];
  }, [choices, lookup, initialKnownGroups, loadChoices]);
  const canReconcile = !partialMembership && membershipAvailable && previewAvailable && additionsChecked;

  useEffect(() => {
    if (!loadChoices || !additionsKey) return;
    const ids = additionsKey.split(",").filter((jid) => !initialKnownGroups.some((group) => group.jid === jid) && !choices.some((group) => group.jid === jid));
    if (ids.length === 0) return;
    let stopped = false;
    loadChoices(ids).then((groups) => {
      if (!stopped) setLookup({ source: initialKnownGroups, key: additionsKey, groups });
    }, () => { if (!stopped) setNotice("Could not check saved draft additions. Your draft is kept; reopen this page to retry."); });
    return () => { stopped = true; };
  }, [additionsKey, initialKnownGroups, loadChoices, choices]);

  async function openChoices() {
    if (pagedChoices) { setOpen(true); return; }
    if (!loadChoices) { setOpen(true); return; }
    if (choicesLoading) return;
    setChoicesLoading(true);
    try { setChoices(await loadChoices()); setOpen(true); }
    catch { setNotice("Could not load groups to add. Your draft is kept; try Add groups again."); }
    finally { setChoicesLoading(false); }
  }

  useEffect(() => {
    if (!gate?.allowed || !membershipAvailable || !previewAvailable) setConfirming(false);
  }, [gate?.allowed, membershipAvailable, previewAvailable]);

  useEffect(() => {
    function load(external: boolean) {
      try {
        // Read current storage rather than event.newValue: queued events can
        // describe an earlier save, or a draft already reset by another tab.
        const latest = decodeBrowserDraft(window.localStorage.getItem(key));
        setSnapshot(latest);
        setStorageFailed(false);
        if (latest.invalid) setNotice(INVALID_DRAFT_NOTICE);
        else if (external) setNotice(EXTERNAL_DRAFT_NOTICE);
      } catch {
        setStorageFailed(true);
        setSnapshot((previous) => previous ?? decodeBrowserDraft(null));
      }
    }

    function onStorage(event: StorageEvent) {
      if (event.key !== key && event.key !== null) return;
      try {
        if (event.storageArea === window.localStorage) load(true);
      } catch { setStorageFailed(true); }
    }

    window.addEventListener("storage", onStorage);
    load(false);
    return () => window.removeEventListener("storage", onStorage);
  }, [key]);

  useEffect(() => {
    // Never write the initial empty state before the browser draft has loaded.
    if (snapshot === null) return;
    let readable = true;
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== snapshot.raw) {
        const latest = decodeBrowserDraft(raw);
        setSnapshot(latest);
        setNotice(latest.invalid ? INVALID_DRAFT_NOTICE : EXTERNAL_DRAFT_NOTICE);
        return;
      }
    } catch {
      readable = false;
      setStorageFailed(true);
    }
    const result = canReconcile
      ? reconcileGroupDraft(snapshot.draft, liveGroups, knownGroups)
      : { draft: snapshot.draft, droppedAdditions: 0 };
    if (result.draft !== snapshot.draft) setSnapshot({ ...snapshot, draft: result.draft });
    if (result.droppedAdditions > 0) {
      setNotice(`${plural(result.droppedAdditions, "draft addition")} removed because the groups are no longer known or active.`);
    }
    if (!readable) return;
    try {
      const raw = hasGroupDraft(result.draft) ? JSON.stringify(result.draft) : null;
      // Do not echo storage events or write again just because live props refresh.
      if (raw !== snapshot.raw) {
        if (raw === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, raw);
      }
      if (raw !== snapshot.raw || snapshot.invalid) {
        setSnapshot({ draft: result.draft, raw, invalid: false });
      }
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }, [snapshot, key, liveGroups, knownGroups, canReconcile]);

  const current = draft ? canReconcile
    ? reconcileGroupDraft(draft, liveGroups, knownGroups).draft : draft : emptyGroupDraft();
  const removed = new Set(current.removed);
  const knownById = new Map(knownGroups.map((group) => [group.jid, group]));
  const liveIds = new Set(liveGroups.map((group) => group.jid));
  const rows: { group: Pick<KnownCampaignGroup, "jid" | "name" | "account"> | CampaignGroupRow; live: CampaignGroupRow | null }[] =
    liveGroups.filter((group) => !removed.has(group.jid)).map((group) => ({ group, live: group }));
  for (const jid of current.added) {
    // A fresh preview can include an addition applied elsewhere while a failed
    // membership read prevents us from safely reconciling the stored draft.
    if (liveIds.has(jid)) continue;
    const group = knownById.get(jid);
    rows.push({ group: group ?? { jid, name: null, account: "Unavailable" }, live: null });
  }
  const assigned = new Set(rows.map(({ group }) => group.jid));
  const available = knownGroups.filter((group) => group.status === "active" && !assigned.has(group.jid));
  const removalRow = rows.find(({ group }) => group.jid === removeJid);
  const removalAvailable = removalRow !== undefined;
  const pausedCount = rows.filter(({ group, live }) => isPausedInDraft(current, group.jid, live)).length;
  // WhatsApp gateway state says nothing about Facebook or Telegram accounts.
  const lineOf = (group: { jid: string; account: string }) =>
    groupLine(availability.map, isSideChannelGroupId(group.jid) ? "" : group.account);
  const stoppedCount = rows.filter(({ group }) => lineStopped(lineOf(group))).length;
  // Nothing in the draft may move while it is being sent.
  const busy = draft === null || applying;
  const staged = draftedJids(current).length;

  useEffect(() => {
    // A refreshed target list can remove the row while its warning is open.
    if (!removalAvailable) setRemoveJid(null);
  }, [removalAvailable]);

  function change(next: CampaignGroupDraft) {
    setSnapshot({ draft: next, raw: snapshot?.raw ?? null, invalid: false });
    setNotice(null);
    setFailure(null);
  }

  function labelOf(jid: string) {
    const group = knownById.get(jid);
    return group ? groupLabel(group) : shortJid(jid);
  }

  async function apply() {
    setConfirming(false);
    if (!gate?.allowed || !membershipAvailable || !previewAvailable || applying) return;
    setApplying(true);
    setFailure(null);
    setNotice(null);
    let outcome: ApplyGroupsOutcome;
    try {
      outcome = await applyCampaignGroupsAction(slug, current);
    } catch {
      outcome = { ok: false, done: [], detail: "The changes could not be sent. Some may have been made: reload to see what the bot has now." };
    }
    // What is now true on the bot leaves the draft; the rest stays staged.
    setSnapshot((previous) => previous && outcome.done.length > 0
      ? { ...previous, draft: withoutJids(previous.draft, outcome.done), invalid: false }
      : previous);
    if (outcome.ok) {
        notifyLiveChange();
      setNotice(`Applied to ${plural(outcome.done.length, "group")}. The campaign uses it from its next run.`);
    } else {
      setFailure(outcome);
    }
    setApplying(false);
  }

  function add(jids: string[]) {
    if (!membershipLoaded) return;
    const liveIds = new Set(liveGroups.map((group) => group.jid));
    change({
      ...current,
      added: [...new Set([...current.added, ...jids.filter((jid) => !liveIds.has(jid))])],
      removed: current.removed.filter((jid) => !jids.includes(jid)),
    });
  }

  return (
    <section className="card campaign-groups" aria-labelledby={`${id}-title`}>
      <div className="card-head">
        <div>
          <div className="heading-with-info"><h2 className="card-title" id={`${id}-title`}>Where it goes</h2><InfoPopover label="Where it goes">{gate?.allowed
            ? "Stage changes here, then apply them to the bot."
            : "Changes are saved in this browser only and do not affect the bot."} Pause affects this campaign only.</InfoPopover></div>

          {gate && !gate.allowed ? <p className="card-note">{gate.reason}</p> : null}
        </div>
        <div className="campaign-group-actions">
          <IconButton type="button" label="Reset draft" tooltip="Reset draft" icon={RotateCcw} disabled={busy || !hasGroupDraft(current)} onClick={() => change(emptyGroupDraft())} />
          <IconButton type="button" label="Add groups" tooltip="Add groups" icon={Plus} className=" campaign-group-add" ref={addButton} disabled={busy || !membershipLoaded || choicesLoading} onClick={() => { void openChoices(); }} />
          {gate ? (
            <button type="button" className="btn btn-primary"
              disabled={busy || !gate.allowed || staged === 0}
              title={gate.allowed ? undefined : gate.reason}
              onClick={() => setConfirming(true)}>
              {applying ? "Applying…" : staged > 0 ? `Apply ${plural(staged, "change")}` : "Apply changes"}
            </button>
          ) : null}
        </div>
      </div>
      <div className="campaign-group-feedback">
        <StoppedLinesNotice state={availability} />
        <p className="card-note">{plural(rows.length, "group")} in draft · {rows.length - pausedCount} participating · {pausedCount} paused{stoppedCount > 0 ? ` · ${stoppedCount} on a line that is not posting` : ""}
          <span className="campaign-group-deltas">{current.added.length} added · {current.removed.length} removed</span>
        </p>
        <p className="card-note" role="status">{draft === null ? "Loading browser draft…" : storageFailed ? "Edits are kept on this page." : hasGroupDraft(current) ? "Draft saved in this browser." : "No local changes."}</p>
        {storageFailed ? <PageNotice heading="Draft storage unavailable">Browser storage is unavailable. Edits are kept on this page only; reloading may restore an older draft.</PageNotice> : null}
        {notice ? <PageNotice heading="Campaign assignments updated" tone="success">{notice}</PageNotice> : null}
        {failure ? (
          <PageNotice heading="Campaign assignments need attention" tone="error">
            <p>{failure.detail}</p>
            {failure.failures?.length ? (
              <ul>{failure.failures.map((entry) => (
                <li key={entry.jid}><strong>{labelOf(entry.jid)}</strong>: {entry.detail}
                  {entry.problems?.length ? <ul>{entry.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul> : null}
                </li>
              ))}</ul>
            ) : null}
          </PageNotice>
        ) : null}
      </div>
      <div className="table-wrap" role="region" aria-label="Campaign groups, scroll horizontally for actions" tabIndex={0}>
        <table className="data">
          <thead><tr>
            <th scope="col">Group</th><th scope="col">Today (live)</th><th scope="col">Ref</th><th scope="col">Variant</th>
            <th scope="col">Line</th><th scope="col">Replies to</th><th scope="col">Cadence</th><th scope="col">Actions</th>
          </tr></thead>
          <tbody>
            {rows.map(({ group, live }) => {
              const pausedHere = isPausedInDraft(current, group.jid, live);
              const stagedPause = current.paused.includes(group.jid);
              const line = lineOf(group);
              const stopped = lineStopped(line);
              return (
              <tr key={group.jid}>
                <td>
                  <div className="cell-strong group-name-line">{groupLabel(group)}{isSideChannelGroupId(group.jid) ? <ChannelBadge jid={group.jid} /> : null}</div>
                  <div className="cell-mono">{shortJid(group.jid)}</div>
                  {!live ? <StatusLabel className="pill-info campaign-group-draft-badge">Draft addition</StatusLabel> : null}
                </td>
                {/* The campaign's own pause stays first: it is the more specific
                    fact and the thing this screen edits. Below it, a stopped line
                    replaces whatever the cap worked out, carrying that answer in
                    its title so nothing is lost. */}
                <td>{pausedHere ? <>
                    <StatusLabel className="pill-warning">{stagedPause ? "Paused · draft" : "Paused"}</StatusLabel>
                    {stopped ? <div className="cell-muted">{lineNote(line)}</div> : null}
                  </>
                  : live?.paused ? <StatusLabel className="pill-info">Resumes · draft</StatusLabel>
                  : !live ? <span className="cell-muted">—</span>
                    : stopped ? <StatusLabel className={` ${line.tone}`}
                        title={[lineReason(group.account, line),
                          `Otherwise: ${live.sendsToday ? "posts today" : live.capRemaining === 0 ? "the group is full" : atCapTitle(live)}`]
                          .filter(Boolean).join(" ")}>
                        Not posting · {lineNote(line)}
                      </StatusLabel>
                    : live.sendsToday ? <StatusLabel className="pill-success">Posts</StatusLabel>
                      : isSideChannelGroupId(group.jid) ? <StatusLabel className="pill-warning">Not posting today</StatusLabel>
                      : <StatusLabel className="pill-warning" title={atCapTitle(live)}>
                          {live.capRemaining === 0
                            ? "Group full"
                            : `At cap${live.nextDay ? ` · ${botDayLabel(live.nextDay)}` : ""}`}
                        </StatusLabel>}</td>
                <td className="cell-mono">{live?.ref ?? "—"}</td>
                <td className="cell-muted">{live?.variant == null ? "—" : `${live.variant + 1}/${variantCount}`}</td>
                <td className="cell-muted">
                  {group.account}{stopped ? " " : null}
                  {stopped ? <StatusLabel className={` ${line.tone} line-state`}
                    title={lineReason(group.account, line) ?? undefined}>{line.label}</StatusLabel> : null}
                </td>
                <td className="cell-mono">{live?.contactNumber ?? "—"}</td>
                <td className="cell-muted">{!live ? "daily (draft)" : live.weekly.length > 0 ? live.weekly.join(", ") : "daily"}</td>
                <td className="cell-actions">
                  <div className="campaign-group-row-actions">
                    <button type="button" className="btn campaign-group-toggle" disabled={busy}
                      aria-label={`${pausedHere ? "Resume" : "Pause"} ${groupLabel(group)} in this campaign`}
                      onClick={() => change(togglePause(current, group.jid, live))}>
                      {pausedHere ? <Play size={14} aria-hidden /> : <Pause size={14} aria-hidden />}
                      {pausedHere ? "Resume" : "Pause"}
                    </button>
                    <button type="button" className="row-action row-action-danger" disabled={busy}
                      aria-label={`Remove ${groupLabel(group)} from campaign`} title="Remove from campaign draft"
                      onClick={() => setRemoveJid(group.jid)}><Trash2 size={16} aria-hidden /></button>
                  </div>
                </td>
              </tr>
              );
            })}
            {rows.length === 0 ? <tr><td colSpan={8}><div className="empty">No groups in this draft. Add groups to get started.</div></td></tr> : null}
          </tbody>
        </table>
      </div>
      {open && membershipLoaded ? pagedChoices ? <PaginatedPicker kind="groups" exclude={[...assigned]} lines={availability.map}
        close={() => setOpen(false)} choose={rows => {
          setChoices(previous => [...previous, ...rows.map(row => ({ jid: row.id, name: row.name, account: row.account ?? "default", status: row.status ?? "active" }))]);
          add(rows.map(row => row.id)); setOpen(false);
        }} /> : <AddGroupsDialog groups={available} close={() => setOpen(false)} add={add} /> : null}
      {removalRow ? <RemoveGroupDialog group={removalRow.group} close={() => setRemoveJid(null)}
        fallbackFocus={addButton} confirm={() => {
          const jid = removalRow.group.jid;
          // A removal takes the group's pause or resume with it.
          const rest = withoutJids(current, [jid]);
          change({ ...rest, removed: removalRow.live ? [...rest.removed, jid] : rest.removed });
          setRemoveJid(null);
        }} /> : null}
      {confirming && gate?.allowed ? (
        <ApplyDialog draft={current} warning={gate.warning}
          close={() => setConfirming(false)} confirm={() => { void apply(); }} />
      ) : null}
    </section>
  );
}
