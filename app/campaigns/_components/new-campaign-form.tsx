"use client";
import { PaginatedPicker } from "@/app/_components/paginated-picker";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { Days } from "@/app/_components/weekdays";
import { ALL_WEEKDAYS, CAMPAIGN_IMAGE_ACCEPT, CAMPAIGN_IMAGE_BYTES, CAMPAIGN_REQUIRES_ALL, campaignImageFilename, campaignSlug, campaignDraftError,
  type CampaignDraft, type CampaignImageUpload, type CampaignRequirements } from "@/src/domains/campaign-create";
import { CAMPAIGN_DRAFT_KEY, parseCampaignDraft } from "@/src/lib/campaign-draft";
import { draftFiles, keepDraftFiles } from "@/src/lib/campaign-files";
import { worstCaseRunSeconds } from "@/src/lib/format";
import type { Group, Tracking } from "@/src/lib/types";
import type { WriteGate } from "@/src/lib/write-capabilities";
import { useLineAvailability } from "@/app/_components/use-line-availability";
import { groupLine, lineNote, lineWithheld } from "@/src/domains/line-availability";

type GroupChoice = Pick<Group, "jid" | "name" | "account" | "status">;
type Picture = { id: string; file: File; preview: string; uploaded?: CampaignImageUpload };
export function NewCampaignForm({ groups: incomingGroups, gate, loadError, paginated = false, keyPrefix,
  nextHref = "/campaigns/new/caption", cancelHref = "/campaigns", requirements = CAMPAIGN_REQUIRES_ALL }: {
  groups: GroupChoice[]; gate: WriteGate; loadError?: string; paginated?: boolean; keyPrefix?: string;
  /** Whether this bot needs pictures and groups (`campaignRequirements`). */
  requirements?: CampaignRequirements;
  /** The caption step, and where Cancel goes: the wizard runs the same form under its own URLs. */
  nextHref?: string; cancelHref?: string;
}) {
  const [lastGroups, setLastGroups] = useState(incomingGroups);
  if (!loadError && lastGroups !== incomingGroups) setLastGroups(incomingGroups);
  const [pickedGroups, setPickedGroups] = useState<GroupChoice[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  /** Whether each line is posting, so a form cannot build a campaign toward
   *  one that is disconnected. */
  const availability = useLineAvailability();
  const groups = paginated ? pickedGroups : loadError ? lastGroups : incomingGroups;
  const router = useRouter();
  const [name, setName] = useState("");
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [time, setTime] = useState("");
  const [days, setDays] = useState([...ALL_WEEKDAYS]);
  const [cadence, setCadence] = useState("daily");
  const [timezone, setTimezone] = useState("Africa/Harare");
  const [selected, setSelected] = useState<Record<string, { paused?: boolean; weekdays?: number[] }>>({});
  const [search, setSearch] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [tracking, setTracking] = useState<Tracking>({});
  const [comment, setComment] = useState("");
  const [weeklyComment, setWeeklyComment] = useState("");
  const [alertTo, setAlertTo] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const inFlight = useRef(false);
  const requestId = useRef("");
  const urls = useRef(new Set<string>());
  useEffect(() => () => { for (const url of urls.current) URL.revokeObjectURL(url); }, []);
  // Coming back from the caption step must find the details as they were left.
  useEffect(() => {
    let stashed;
    try {
      const raw = sessionStorage.getItem(CAMPAIGN_DRAFT_KEY);
      if (!raw) return;
      stashed = parseCampaignDraft(raw);
    } catch { return; }
    const { draft, groupNames } = stashed;
    requestId.current = draft.requestId;
    setName(draft.name); setEnabled(draft.enabled);
    if (draft.schedule) {
      setTime(draft.schedule.time); setTimezone(draft.schedule.timezone);
      setCadence(draft.schedule.weekdays.length === 7 ? "daily" : "weekdays"); setDays([...draft.schedule.weekdays]);
    }
    setSelected(Object.fromEntries(draft.groups.map(({ jid, ...settings }) => [jid, settings])));
    // A draft keeps each group's jid, not its line, so this restore cannot say
    // which line these are on: the empty account means exactly that. It used to
    // say `default`, which is usually a real line, and `unavailable` below reads
    // these rows in paginated mode -- so a disconnected `default` called every
    // restored group unavailable and offered to drop the lot. Unknown now stays
    // unknown, and nothing is hidden or removed on a line nobody looked up.
    setPickedGroups(draft.groups.map(({ jid }) => ({ jid, name: groupNames[jid] ?? null, account: "", status: "active" })));
    void draftFiles().then((files) => setPictures(draft.images.flatMap((image) => {
      const file = files.get(image.key);
      if (!file) return [];
      const preview = URL.createObjectURL(file); urls.current.add(preview);
      return [{ id: crypto.randomUUID(), file, preview, uploaded: image }];
    })));
    setTracking(draft.tracking ?? {}); setComment(draft.comment ?? ""); setWeeklyComment(draft.weeklyComment ?? "");
    setAlertTo(draft.failureAlertTo ?? "");
  }, []);
  const slug = campaignSlug(name);
  const campaignDays = cadence === "daily" ? ALL_WEEKDAYS : days;
  const query = search.trim().toLowerCase();
  const matching = groups.filter((group) => `${group.name ?? "Unnamed group"} ${group.jid} ${group.account}`.toLowerCase().includes(query));
  /** A group this campaign could post to. A disconnected line has nothing to
   *  post through; a paused one is a deliberate stop that one click undoes, so
   *  it stays pickable and only wears a note. */
  const pickable = (group: GroupChoice) =>
    group.status === "active" && !lineWithheld(groupLine(availability.map, group.account));
  const unavailable = Object.keys(selected).filter((jid) => !groups.some((group) => group.jid === jid && pickable(group)));
  // A paused assignment sends nothing, so it does not lengthen the run.
  const sending = Object.values(selected).filter((settings) => !settings.paused).length;
  function pick(files: FileList | null) {
    if (!files) return;
    const list = Array.from(files);
    const invalid = list.find((file) => !CAMPAIGN_IMAGE_ACCEPT.split(",").includes(file.type) || file.size <= 0 || file.size > CAMPAIGN_IMAGE_BYTES);
    if (invalid) { setError(`${invalid.name}: choose a nonempty JPEG or PNG picture up to 6 MiB.`); return; }
    if (pictures.length + list.length > 20) { setError("Choose at most 20 pictures."); return; }
    if (new Set([...pictures.map((item) => item.file.name), ...list.map((file) => file.name)]).size !== pictures.length + list.length) { setError("Choose pictures with different filenames."); return; }
    setError("");
    setPictures((current) => [...current, ...list.map((file) => {
      const preview = URL.createObjectURL(file); urls.current.add(preview);
      return { id: crypto.randomUUID(), file, preview };
    })]);
  }
  function remove(id: string) {
    const item = pictures.find((picture) => picture.id === id);
    if (item) { URL.revokeObjectURL(item.preview); urls.current.delete(item.preview); }
    setPictures((current) => current.filter((picture) => picture.id !== id));
  }
  function move(index: number, offset: number) {
    setPictures((current) => { const next = [...current]; [next[index], next[index + offset]] = [next[index + offset], next[index]]; return next; });
  }
  async function describe(picture: Picture): Promise<CampaignImageUpload> {
    // The bot names where its workspace's pictures go; a key elsewhere is refused.
    if (!keyPrefix) throw new Error("The bot reports no usable picture location, so pictures cannot be added yet.");
    if (picture.uploaded?.key.startsWith(`${keyPrefix}${slug}/`)) return picture.uploaded;
    const digest = await crypto.subtle.digest("SHA-256", await picture.file.arrayBuffer());
    const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const contentType = picture.file.type as CampaignImageUpload["contentType"];
    const filename = campaignImageFilename(picture.file.name, sha256, contentType);
    return { filename, sha256, contentType, bytes: picture.file.size,
      key: `${keyPrefix}${slug}/${sha256}.${contentType === "image/png" ? "png" : "jpg"}` };
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      requestId.current ||= crypto.randomUUID();
      const images = await Promise.all(pictures.map(describe));
      const configuredTracking = Object.fromEntries(Object.entries(tracking).filter(([, value]) => value?.trim()).map(([key, value]) => [key, value!.trim()]));
      const draft: CampaignDraft = { requestId: requestId.current, slug, name: name.trim(), enabled, images,
        // Omitted entirely unless this bot still needs one: a campaign is given
        // its time on the Day timeline, not here.
        ...(requirements.schedule ? { schedule: { time, timezone: timezone.trim() || "Africa/Harare", weekdays: [...campaignDays] } } : {}),
        groups: Object.entries(selected).map(([jid, settings]) => ({ jid, ...settings })),
        ...(Object.keys(configuredTracking).length ? { tracking: configuredTracking } : {}),
        ...(comment.trim() ? { comment: comment.trim() } : {}), ...(weeklyComment.trim() ? { weeklyComment: weeklyComment.trim() } : {}),
        ...(alertTo.trim() ? { failureAlertTo: alertTo.trim() } : {}) };
      const invalid = campaignDraftError(draft, undefined, requirements);
      if (invalid) { setError(invalid); return; }
      // Nothing is sent yet: the pictures upload when the campaign is created.
      const groupNames = Object.fromEntries(draft.groups.flatMap(({ jid }) => {
        const found = groups.find((group) => group.jid === jid)?.name;
        return found ? [[jid, found] as [string, string]] : [];
      }));
      await keepDraftFiles(new Map(pictures.map((picture, index) => [images[index].key, picture.file])));
      try { sessionStorage.setItem(CAMPAIGN_DRAFT_KEY, JSON.stringify({ version: 1, draft: structuredClone(draft), groupNames })); }
      catch { setError("Browser storage is unavailable, so these details cannot be carried to the captions step."); return; }
      router.push(nextHref);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The pictures could not be prepared. Your form is kept; try again.");
    }
    finally { inFlight.current = false; setBusy(false); setProgress(""); }
  }
  return <form className="new-campaign" onSubmit={submit}>
    {loadError ? <div className="banner" role="status">Could not refresh groups or save availability. Your form is kept. {loadError}</div> : null}
    {!gate.allowed ? <div className="banner" role="status">{gate.reason} You can prepare the form here.</div> : null}
    <fieldset disabled={busy} className="campaign-create-fields">
      <section className="card card-pad"><h2 className="card-title">Campaign</h2>
        <label className="modal-label" htmlFor="campaign-name">Name</label><input className="modal-input" id="campaign-name" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
        {slug ? <p className="card-note">Campaign ID: {slug}</p> : null}
        <label className="campaign-check"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />Enabled</label>
        <p className="card-note">{requirements.schedule
          ? "Starts switched off. When enabled, it posts at the next scheduled time."
          : "Starts switched off, and with no posting time. Add it to the Day timeline on Home to choose when it posts."}</p>
      </section>
      <section className="card card-pad"><h2 className="card-title">Pictures</h2>
        <p className="card-note">{requirements.pictures ? null : "Optional. Without a picture, each post is the caption as a text message. "}JPEG or PNG, up to 6 MiB each. Multiple pictures rotate one per scheduled run in this order.</p>
        <label className="modal-label" htmlFor="campaign-pictures">Add pictures</label><input id="campaign-pictures" type="file" accept={CAMPAIGN_IMAGE_ACCEPT} multiple onChange={(event) => { pick(event.target.files); event.target.value = ""; }} />
        <div className="campaign-create-pictures">{pictures.map((picture, index) => <figure key={picture.id}>
          {/* Local object URLs are previews of files that have not been uploaded. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={picture.preview} alt={`Picture ${index + 1}: ${picture.file.name}`} />
          <figcaption>{index + 1}. {picture.file.name}</figcaption><div className="campaign-create-picture-actions">
            <button className="btn" type="button" disabled={index === 0} aria-label={`Move picture ${index + 1} up`} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
            <button className="btn" type="button" disabled={index === pictures.length - 1} aria-label={`Move picture ${index + 1} down`} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
            <button className="btn" type="button" aria-label={`Remove picture ${index + 1}`} onClick={() => remove(picture.id)}><Trash2 size={14} /></button>
          </div></figure>)}</div>
      </section>
      {/* The posting time is asked for only by a bot that cannot store a
          campaign without one. Otherwise the campaign is created with no runs
          and the Day timeline is where it is given a time. */}
      {requirements.schedule ? <section className="card card-pad"><h2 className="card-title">Schedule</h2><div className="campaign-create-columns">
        <div><label className="modal-label" htmlFor="campaign-time">Posting time</label><input className="modal-input" id="campaign-time" type="time" required value={time} onChange={(event) => setTime(event.target.value)} /><p className="card-note">{timezone || "Africa/Harare"}</p></div>
        <div><label className="modal-label" htmlFor="campaign-cadence">Repeat</label><select className="modal-input" id="campaign-cadence" value={cadence} onChange={(event) => setCadence(event.target.value)}><option value="daily">Every day</option><option value="weekdays">Selected weekdays</option></select></div></div>
        {cadence === "weekdays" ? <Days label="Campaign weekdays" value={days} onChange={setDays} /> : null}
      </section> : null}
      <section className="card card-pad"><h2 className="card-title">Groups</h2><p className="card-note">{requirements.groups ? null : "Optional. You can add groups later from the campaign's page. "}Each group uses its existing sending line. {Object.keys(selected).length} selected.
        {sending ? ` Each run takes up to about ${Math.round(worstCaseRunSeconds(sending) / 60)} min; the bot gives it as long as its groups need.` : ""}</p>
        {paginated ? <><button type="button" className="btn" onClick={() => setPickerOpen(true)}>Add groups</button>
          {pickerOpen ? <PaginatedPicker kind="groups" exclude={Object.keys(selected)} lines={availability.map} close={() => setPickerOpen(false)} choose={rows => {
            setPickedGroups(previous => [...previous, ...rows.map(row => ({ jid: row.id, name: row.name, account: row.account ?? "", status: row.status ?? "active" }))]);
            setSelected(previous => ({ ...previous, ...Object.fromEntries(rows.map(row => [row.id, {}])) })); setPickerOpen(false);
          }} /> : null}
          <div className="campaign-create-groups">{groups.filter(group => selected[group.jid]).map(group => <div key={group.jid}>{group.name || group.jid}
            <button type="button" className="row-action" aria-label={`Remove ${group.name || group.jid}`} onClick={() => setSelected(previous => { const next = { ...previous }; delete next[group.jid]; return next; })}>Remove</button></div>)}</div>
        </> : <>
        <label className="modal-label" htmlFor="campaign-group-search">Search groups</label><input id="campaign-group-search" className="modal-input" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, group ID or line…" />
        <div className="campaign-create-group-actions"><button className="btn" type="button" onClick={() => setSelected((current) => ({ ...current, ...Object.fromEntries(matching.filter(pickable).map((group) => [group.jid, current[group.jid] ?? {}])) }))}>Select matching active groups</button>
          <button className="btn" type="button" onClick={() => setSelected({})}>Clear selection</button></div>
        <div className="campaign-create-groups" role="group" aria-label="Campaign groups">{matching.map((group) => <label key={group.jid}>
          <input type="checkbox" checked={Boolean(selected[group.jid])} disabled={!pickable(group)} onChange={(event) => setSelected((current) => { const next = { ...current }; if (event.target.checked) next[group.jid] = {}; else delete next[group.jid]; return next; })} />
          <span><strong>{group.name ?? "Unnamed group"}</strong><small>{group.jid} · {group.account}{group.status !== "active" ? ` · ${group.status}` : ""}{lineNote(groupLine(availability.map, group.account)) ? ` · ${lineNote(groupLine(availability.map, group.account))}` : ""}</small></span></label>)}
          {!matching.length ? <p className="card-note">No groups match.</p> : null}</div>
        </>}
        {unavailable.length ? <p role="alert">Selected groups are unavailable: {unavailable.join(", ")} <button type="button" className="btn" onClick={() => setSelected((current) => Object.fromEntries(Object.entries(current).filter(([jid]) => !unavailable.includes(jid))))}>Remove unavailable groups</button></p> : null}
      </section>
      <details className="card card-pad campaign-create-advanced"><summary>Advanced settings <span className="card-note">Optional</span></summary>
        <p className="card-note">Leave these fields blank to use the existing defaults.</p>
        <label className="modal-label" htmlFor="campaign-timezone">Timezone</label><input className="modal-input" id="campaign-timezone" placeholder="Africa/Harare" value={timezone} onChange={(event) => setTimezone(event.target.value)} />
        <h3>Tracking and contact</h3>{([ ["prefix", "Ref prefix"], ["label", "Tracking label"], ["number", "Contact number override"], ["prefill", "WhatsApp message template"], ["link_line", "Link line template"] ] as const).map(([key, label]) => <div key={key}><label className="modal-label" htmlFor={`tracking-${key}`}>{label}</label><input className="modal-input" id={`tracking-${key}`} value={tracking[key] ?? ""} onChange={(event) => setTracking((current) => ({ ...current, [key]: event.target.value }))} /></div>)}
        <p className="card-note">Tracking is off when blank. Set a ref prefix to enable it. Without a contact override, the existing shared contact or posting number is used.</p>
        <h3>Group restrictions</h3><p className="card-note">{requirements.schedule
          ? "Groups inherit campaign weekdays. Optional restrictions must use those weekdays; pausing affects this campaign only."
          : "Pausing affects this campaign only. Weekday restrictions need a posting time, which this campaign is given on the Day timeline."}</p>
        {Object.entries(selected).map(([jid, settings]) => <div className="campaign-create-restriction" key={jid}><strong>{groups.find((group) => group.jid === jid)?.name ?? jid}</strong>
          <label className="campaign-check"><input type="checkbox" checked={settings.paused ?? false} onChange={(event) => setSelected((current) => ({ ...current, [jid]: { ...current[jid], paused: event.target.checked } }))} />Pause for this campaign</label>
          {requirements.schedule ? <label className="campaign-check"><input type="checkbox" checked={settings.weekdays !== undefined} onChange={(event) => setSelected((current) => ({ ...current, [jid]: { ...current[jid], weekdays: event.target.checked ? [...campaignDays] : undefined } }))} />Restrict weekdays</label> : null}
          {requirements.schedule && settings.weekdays !== undefined ? <Days label={`Weekdays for ${jid}`} value={settings.weekdays} allowed={campaignDays} onChange={(weekdays) => setSelected((current) => ({ ...current, [jid]: { ...current[jid], weekdays } }))} /> : null}</div>)}
        <h3>Operational settings</h3>
        <label className="modal-label" htmlFor="campaign-note">Campaign note</label><textarea id="campaign-note" className="modal-input" maxLength={2000} value={comment} onChange={(event) => setComment(event.target.value)} />
        <label className="modal-label" htmlFor="campaign-weekly-note">Weekly note</label><textarea id="campaign-weekly-note" className="modal-input" maxLength={2000} value={weeklyComment} onChange={(event) => setWeeklyComment(event.target.value)} />
        <label className="modal-label" htmlFor="campaign-alert">Failure alert WhatsApp number</label><input id="campaign-alert" className="modal-input" placeholder="Off by default" value={alertTo} onChange={(event) => setAlertTo(event.target.value)} />
      </details>
    </fieldset>
    {error ? <div className="modal-error" role="alert">{error}</div> : null}
    <div className="campaign-create-submit"><button className="btn" type="button" disabled={busy} onClick={() => router.push(cancelHref)}>Cancel</button><button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Preparing…" : "Next"}</button></div>
    <p className="card-note">Captions come next. The campaign is created once at least one caption is written.</p>
    {progress ? <p role="status">{progress}</p> : null}
  </form>;
}
