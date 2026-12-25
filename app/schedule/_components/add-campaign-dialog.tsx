"use client";

import { InfoPopover } from "@/app/_components/info-popover";
import Link from "next/link";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { SyncNotice, syncProblem, useLivePage } from "@/app/_components/live-page";
import { LoadMore, useDebounced } from "@/app/_components/use-live";
import { Days } from "@/app/_components/weekdays";
import { ALL_WEEKDAYS } from "@/src/domains/campaign-days";
import type { CampaignRow } from "@/src/lib/live-types";
import { randomRunnerCampaignProblem } from "@/src/domains/random-delivery";

export type RunnerCampaignSelection = { campaign: CampaignRow; time: string; weekdays: number[] };
type RunnerDialogState = {
  pending: boolean; uncertain: boolean; error?: string; unavailableReason?: string;
  selection?: RunnerCampaignSelection; retry: () => void;
};

export function AddCampaignDialog({ timezone, close, add, mode = "timeline", runner }: {
  timezone: string; close: () => void;
  add: (campaign: CampaignRow, time: string, weekdays: number[]) => string | undefined;
  mode?: "timeline" | "random"; runner?: RunnerDialogState;
}) {
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<CampaignRow | null>(runner?.selection?.campaign ?? null);
  const [time, setTime] = useState(runner?.selection?.time ?? "");
  const [cadence, setCadence] = useState(runner?.selection && runner.selection.weekdays.length < 7 ? "weekdays" : "daily");
  const [days, setDays] = useState([...(runner?.selection?.weekdays ?? ALL_WEEKDAYS)]);
  const [error, setError] = useState<string>();
  const query = new URLSearchParams({ q: useDebounced(search, 300) }).toString();
  const data = useLivePage<CampaignRow>("campaigns", null, query, row => row.slug, root);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    element?.showModal();
    searchInput.current?.focus();
    return () => { element?.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  const weekdays = cadence === "daily" ? ALL_WEEKDAYS : days;
  const random = mode === "random";
  const locked = random && Boolean(runner?.pending || runner?.uncertain);
  const chosen = data.rows.find(row => row.slug === selected?.slug) ?? selected;
  const selectionProblem = random ? runner?.unavailableReason ?? (syncProblem(data.page?.sync, data.error)
    ? "The campaign list is out of date. Wait for a refresh before adding." : chosen ? randomRunnerCampaignProblem(chosen) : undefined) : undefined;
  const title = random ? "Add campaign to runner" : "Add campaign to timeline";
  const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) && !time.endsWith(":00");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (random && runner?.uncertain) { if (!runner.pending) runner.retry(); return; }
    if (locked || !selected || !validTime || !weekdays.length) return;
    if (selectionProblem) { setError(selectionProblem); return; }
    // Use a refreshed loaded row if polling changed it, but retain selections
    // across searches and pages, just like the existing assignment pickers.
    const campaign = data.rows.find(row => row.slug === selected.slug) ?? selected;
    const failure = add(campaign, time, [...weekdays]);
    if (failure) setError(failure);
    else if (!random) close();
  }
  return <dialog ref={dialog} className={`campaign-group-dialog${random ? " random-runner-dialog" : ""}`} aria-labelledby="add-campaign-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <form onSubmit={submit}><div ref={root}>
      <div className="heading-with-info"><h2 id="add-campaign-title" className="modal-title">{title}</h2><InfoPopover label={title}>{random
        ? "Choose a switched-on campaign that has no recurring run. Add to runner saves it immediately. The selected time is used only when random delivery is off."
        : "Choose a campaign and a recurring schedule. Use Save changes on the timeline to apply it."}</InfoPopover></div>
      {random && <p className="card-note">Random delivery chooses dispatch times within 05:00–22:00 Africa/Harare on the selected weekdays, subject to existing delivery limits. Adding a campaign does not send it immediately.</p>}

      <label className="modal-label" htmlFor="timeline-campaign-search">Search campaigns</label>
      <input ref={searchInput} id="timeline-campaign-search" className="modal-input" type="search" value={search} disabled={locked}
        onChange={event => setSearch(event.target.value)} />
      <SyncNotice inline sync={data.page?.sync} error={data.error} />
      <div className="campaign-group-options" role="group" aria-label="Available campaigns" aria-busy={data.loading}>
        {data.rows.map(campaign => random ? <div key={campaign.slug} className="campaign-group-option-row" data-live-id={campaign.slug}>
          <label className="campaign-group-option">
            <input type="radio" name="timeline-campaign" checked={selected?.slug === campaign.slug}
              disabled={locked || Boolean(randomRunnerCampaignProblem(campaign))}
              onChange={() => { setSelected(campaign); setError(undefined); }} />
            <span>{campaign.name || campaign.slug}<span className="random-runner-option-note">{randomRunnerCampaignProblem(campaign) ?? "Not in runner"}</span></span>
          </label>
          {campaign.storeEnabled === false ? <p className="random-runner-enable"><Link prefetch={false} href={`/campaigns/${campaign.slug}`}>Open {campaign.name || campaign.slug} to enable it</Link></p> : null}
        </div> : <label key={campaign.slug} className="campaign-group-option" data-live-id={campaign.slug}>
          <input type="radio" name="timeline-campaign" checked={selected?.slug === campaign.slug}
            onChange={() => { setSelected(campaign); setError(undefined); }} />
          <span>{campaign.name || campaign.slug}{(campaign.storeEnabled ?? campaign.enabled) ? "" : " · Campaign off"}
            {campaign.hour === null ? " · No run on this day" : ""}</span>
        </label>)}
        {!data.loading && !data.error && data.rows.length === 0 && <p className="card-note">No campaigns match.</p>}
      </div>
      {!locked && (!random || data.page?.nextCursor) && <LoadMore next={data.page?.nextCursor} loading={data.loading} load={data.loadMore} />}
      {selected && <p className="card-note" role="status">Selected: {selected.name || selected.slug}.
        {!random && !(selected.storeEnabled ?? selected.enabled) ? " This campaign will stay switched off." : ""}</p>}
      <p className="card-note">{random ? "Normal-mode time and posting weekdays" : "Posting time and weekdays"} in {timezone}.</p>
      <label className="modal-label" htmlFor="timeline-add-time">{random ? "Time in normal mode" : "Posting time"}</label>
      <input id="timeline-add-time" className="modal-input" type="time" required value={time} disabled={locked} onChange={event => { setTime(event.target.value); setError(undefined); }} />
      {time.endsWith(":00") && <p className="caption-error">Choose a posting time that is not on the hour.</p>}
      <label className="modal-label" htmlFor="timeline-add-repeat">Repeat</label>
      <select id="timeline-add-repeat" className="modal-input" value={cadence} disabled={locked} onChange={event => setCadence(event.target.value)}>
        <option value="daily">Every day</option><option value="weekdays">Selected weekdays</option>
      </select>
      {cadence === "weekdays" && <Days label="Posting weekdays" value={days} onChange={setDays} disabled={locked} />}
      {!weekdays.length && <p className="caption-error">Choose at least one weekday.</p>}
      {(error || runner?.error || selectionProblem) && <p className="modal-error" role="alert">{error || runner?.error || selectionProblem}</p>}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={close}>{locked ? "Close" : "Cancel"}</button>
        <button type="submit" className="btn btn-primary" disabled={runner?.pending || (!runner?.uncertain && (!selected || !validTime || !weekdays.length || Boolean(selectionProblem)))}>
          {random ? runner?.pending ? "Saving…" : runner?.uncertain ? "Retry original request" : "Add to runner" : "Add to timeline"}
        </button>
      </div>
    </div></form>
  </dialog>;
}
