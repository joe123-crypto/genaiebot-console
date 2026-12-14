"use client";

import { InfoPopover } from "@/app/_components/info-popover";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { SyncNotice, useLivePage } from "@/app/_components/live-page";
import { LoadMore, useDebounced } from "@/app/_components/use-live";
import { Days } from "@/app/_components/weekdays";
import { ALL_WEEKDAYS } from "@/src/domains/campaign-days";
import type { CampaignRow } from "@/src/lib/live-types";

export function AddCampaignDialog({ timezone, close, add }: {
  timezone: string; close: () => void;
  add: (campaign: CampaignRow, time: string, weekdays: number[]) => string | undefined;
}) {
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<CampaignRow | null>(null);
  const [time, setTime] = useState("");
  const [cadence, setCadence] = useState("daily");
  const [days, setDays] = useState([...ALL_WEEKDAYS]);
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
  const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) && !time.endsWith(":00");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || !validTime || !weekdays.length) return;
    // Use a refreshed loaded row if polling changed it, but retain selections
    // across searches and pages, just like the existing assignment pickers.
    const campaign = data.rows.find(row => row.slug === selected.slug) ?? selected;
    const failure = add(campaign, time, [...weekdays]);
    if (failure) setError(failure);
    else close();
  }
  return <dialog ref={dialog} className="campaign-group-dialog" aria-labelledby="add-campaign-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <form onSubmit={submit}><div ref={root}>
      <div className="heading-with-info"><h2 id="add-campaign-title" className="modal-title">Add campaign to timeline</h2><InfoPopover label="Add campaign to timeline">Choose a campaign and a recurring schedule. Use Save changes on the timeline to apply it.</InfoPopover></div>

      <label className="modal-label" htmlFor="timeline-campaign-search">Search campaigns</label>
      <input ref={searchInput} id="timeline-campaign-search" className="modal-input" type="search" value={search}
        onChange={event => setSearch(event.target.value)} />
      <SyncNotice inline sync={data.page?.sync} error={data.error} />
      <div className="campaign-group-options" role="group" aria-label="Available campaigns" aria-busy={data.loading}>
        {data.rows.map(campaign => <label key={campaign.slug} className="campaign-group-option" data-live-id={campaign.slug}>
          <input type="radio" name="timeline-campaign" checked={selected?.slug === campaign.slug}
            onChange={() => { setSelected(campaign); setError(undefined); }} />
          <span>{campaign.name || campaign.slug}{(campaign.storeEnabled ?? campaign.enabled) ? "" : " · Campaign off"}
            {campaign.hour === null ? " · No run on this day" : ""}</span>
        </label>)}
        {!data.loading && !data.error && data.rows.length === 0 && <p className="card-note">No campaigns match.</p>}
      </div>
      <LoadMore next={data.page?.nextCursor} loading={data.loading} load={data.loadMore} />
      {selected && <p className="card-note" role="status">Selected: {selected.name || selected.slug}.
        {(selected.storeEnabled ?? selected.enabled) ? "" : " This campaign will stay switched off."}</p>}
      <p className="card-note">Posting time and weekdays in {timezone}.</p>
      <label className="modal-label" htmlFor="timeline-add-time">Posting time</label>
      <input id="timeline-add-time" className="modal-input" type="time" required value={time} onChange={event => { setTime(event.target.value); setError(undefined); }} />
      {time.endsWith(":00") && <p className="caption-error">Choose a posting time that is not on the hour.</p>}
      <label className="modal-label" htmlFor="timeline-add-repeat">Repeat</label>
      <select id="timeline-add-repeat" className="modal-input" value={cadence} onChange={event => setCadence(event.target.value)}>
        <option value="daily">Every day</option><option value="weekdays">Selected weekdays</option>
      </select>
      {cadence === "weekdays" && <Days label="Posting weekdays" value={days} onChange={setDays} />}
      {!weekdays.length && <p className="caption-error">Choose at least one weekday.</p>}
      {error && <p className="modal-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={!selected || !validTime || !weekdays.length}>Add to timeline</button>
      </div>
    </div></form>
  </dialog>;
}
