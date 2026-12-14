"use client";

import { PageNotice } from "@/app/_components/console-status";
import { StatusLabel } from "@/app/_components/status-label";
import { notifyLiveChange } from "@/app/_components/use-live";

import { useEffect, useState, useTransition } from "react";
import { Pause, Play } from "lucide-react";
import { ConfirmDialog } from "@/app/_components/confirm-dialog";
import { setCampaignEnabledAction } from "@/app/campaigns/actions";
import type { WriteGate } from "@/src/lib/write-capabilities";

/** Said wherever the switch is, so nobody expects it to install a cron. */
export const NO_CRON_NOTE =
  "No runs are scheduled for this campaign. Add it from the Home timeline; switching it on alone does not schedule a run.";

/** What each half of the switch does, said once. The header button below and the
 *  Campaigns table's row ask the operator the same question, and two copies of
 *  this sentence would eventually describe the same change differently. */
export const TURN_ON_BODY = "It posts to its groups from its next run.";
export const TURN_OFF_BODY =
  "It stops posting from its next run, until it is turned back on. Its groups, copy and pictures stay as they are. A run already under way finishes.";

/** The question itself, so the two confirm dialogs are titled alike. */
export function switchTitle(turningOn: boolean, title: string) {
  return `${turningOn ? "Turn on" : "Turn off"} ${title}?`;
}

/**
 * Where a campaign stands, for beside its name.
 *
 * A campaign posts only when the operator's switch is on AND a cron is
 * registered for it AND its schedule is ready. The pill names the first
 * thing in that chain that is stopping it, so "on" is never shown for a
 * campaign that will stay silent. `offLabel` is `campaignOffLabel` of the
 * same row: it is what catches a schedule still pending.
 */
export function CampaignStatus({ storeEnabled, cronEnabled, offLabel }: {
  storeEnabled: boolean;
  cronEnabled?: boolean;
  offLabel?: string | null;
}) {
  if (!storeEnabled) return <StatusLabel className="">Switched off</StatusLabel>;
  if (cronEnabled === false) return <StatusLabel className="pill-warning ">Switched on, but not posting</StatusLabel>;
  if (offLabel) return <StatusLabel className="pill-warning ">Not posting · {offLabel}</StatusLabel>;
  return <StatusLabel className="pill-success ">Posting</StatusLabel>;
}

/** Said under the heading of a campaign with no cron, whatever its switch says. */
export function NoCronNotice() {
  return <PageNotice heading="Campaign is not scheduled">{NO_CRON_NOTE}</PageNotice>;
}

/**
 * The operator's own on/off switch for a campaign: one button for the
 * screen's header, and the question it asks.
 *
 * This edits the operator's switch and only reports the cron: when there is
 * no cron the switch still works, and the screen says plainly (with
 * NoCronNotice) that turning it on will not make the campaign post. Why the
 * button is off, when it is, is its title.
 */
export function CampaignSwitch({ slug, title, storeEnabled, cronEnabled, gate }: {
  slug: string;
  title: string;
  storeEnabled: boolean;
  /** Absent from an older bot; only an explicit false says there is no cron. */
  cronEnabled?: boolean;
  gate: WriteGate;
}) {
  // What the operator asked for, fixed when they clicked: a refresh while the
  // question is open must not flip it under their cursor.
  const [target, setTarget] = useState<boolean | null>(null);
  const [error, setError] = useState<{ detail: string; problems?: string[] } | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!gate.allowed) setTarget(null);
  }, [gate.allowed]);

  function close() {
    setTarget(null);
    setError(null);
  }

  function confirm() {
    if (target === null || !gate.allowed || pending) return;
    startTransition(async () => {
      const outcome = await setCampaignEnabledAction(slug, target);
      if (outcome.ok) { notifyLiveChange(); close(); }
      else setError({ detail: outcome.detail, problems: outcome.problems });
    });
  }

  return (
    <>
      <button type="button" className="btn campaign-switch" disabled={!gate.allowed || pending}
        title={gate.allowed ? undefined : gate.reason}
        onClick={() => setTarget(!storeEnabled)}>
        {storeEnabled ? <Pause size={15} aria-hidden /> : <Play size={15} aria-hidden />}
        {storeEnabled ? "Turn off" : "Turn on"}
      </button>
      {target !== null && gate.allowed ? (
        <ConfirmDialog
          title={switchTitle(target, title)}
          confirmLabel={target ? "Turn on" : "Turn off"}
          danger={!target}
          warning={gate.warning}
          pending={pending}
          error={error}
          onConfirm={confirm}
          onClose={close}
        >
          {target
            ? <p>{TURN_ON_BODY}{cronEnabled === false ? ` ${NO_CRON_NOTE}` : ""}</p>
            : <p>{TURN_OFF_BODY}</p>}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
