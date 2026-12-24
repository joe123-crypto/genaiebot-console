"use client";

import { PageNotice } from "@/app/_components/console-status";
import { InfoPopover } from "@/app/_components/info-popover";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { loadCampaignGroupChoices } from "./group-choices";
import { useRouter } from "next/navigation";
import { PageHead, Stat } from "@/app/_components/ui";
import { CampaignGroups } from "@/app/campaigns/_components/campaign-groups";
import { CampaignImages } from "@/app/campaigns/_components/campaign-images";
import { CampaignSwitch } from "@/app/campaigns/_components/campaign-switch";
import { RandomDeliveryStatus } from "@/app/_components/random-delivery-status";
import { randomDeliveryActive, RANDOM_DELIVERY_WINDOW } from "@/src/domains/random-delivery";
import { CampaignDelivery } from "@/app/campaigns/_components/campaign-delivery";
import { CaptionVariants } from "@/app/campaigns/_components/caption-variants";
import { campaignAssetDir } from "@/src/lib/campaign-images";
import { campaignOffLabel, campaignTitle, groupLabel, plural, worstCaseRunSeconds } from "@/src/lib/format";
import { displaySlotLabel, displayStamp } from "@/src/lib/timezone";
import { useDisplayTimezone } from "@/app/_components/timezone-context";
import { canWrite, canSpreadDelivery, type WriteGate } from "@/src/lib/write-capabilities";
import type { CampaignDetail } from "@/src/domains/campaign-detail";
import { isSideChannelGroupId } from "@/src/domains/group-id";
import type { ReadResource } from "@/src/lib/read-resource";

const UNAVAILABLE_SAVE = "Saving is unavailable until the required campaign data refreshes successfully. Your draft is kept here.";
const NO_GROUPS: [] = [];

/** Adjust this component's state when fresh props arrive, before rendering
 * children. Failed refreshes never replace successful data with empty arrays. */
function useRetainedResource<T>(resource: ReadResource<T>) {
  const [last, setLast] = useState(resource.ok ? resource : null);
  if (resource.ok && resource !== last) setLast(resource);
  return resource.ok ? resource : last;
}

function ReadNotice({ label, resource, lastAt, zone, retry, pending }: {
  label: string;
  resource: ReadResource<unknown>;
  lastAt?: string;
  zone: string;
  retry: () => void;
  pending: boolean;
}) {
  if (resource.ok) return null;
  return (
    <PageNotice heading={`${label} unavailable`} priority={80} actions={<button className="btn" type="button" disabled={pending} onClick={retry}
      aria-label={`Retry ${label.toLowerCase()}`}>{pending ? "Retrying…" : "Retry"}</button>}>
      <div>
        <strong>{label}: {lastAt ? "Could not refresh" : "Unavailable"}.</strong>{" "}
        {lastAt ? <>Showing out-of-date data, last loaded <time dateTime={lastAt}>{displayStamp(lastAt, zone)}</time>. </> : "This section could not load. "}
        <span>{resource.error.detail}</span>
      </div>
    </PageNotice>
  );
}

function UnavailableSection({ title }: { title: string }) {
  return <section className="card card-pad campaign-unavailable"><h2 className="card-title">{title}</h2>
    <p className="card-note">Data is unavailable. Retry to load this section.</p></section>;
}

type Props = {
  slug: string;
  detail: CampaignDetail;
  writable: boolean;
  captionUnavailableReason?: string;
  imageUnavailableReason: string;
};

// Also guard callers that reuse the view when navigating between campaigns.
export function CampaignDetailView(props: Props) {
  return <CampaignDetailContent key={props.slug} {...props} />;
}

function CampaignDetailContent({ slug, detail, writable, captionUnavailableReason, imageUnavailableReason }: Props) {
  const displayZone = useDisplayTimezone();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const campaignSnapshot = useRetainedResource(detail.campaign);
  const previewSnapshot = useRetainedResource(detail.preview);
  const membershipSnapshot = useRetainedResource(detail.membership);
  const campaign = campaignSnapshot?.data;
  const preview = previewSnapshot?.data;
  const membership = membershipSnapshot?.data;
  const knownGroups = useMemo(() => membership ? membership.groups.map(({ jid, name, account, status }) =>
    ({ jid, name, account, status })) : NO_GROUPS, [membership]);
  // A stale capability response must never leave a write armed.
  const writes = detail.writes.ok ? detail.writes.data ?? undefined : undefined;
  const configurationFresh = detail.campaign.ok && detail.writes.ok;
  const assignmentsFresh = configurationFresh && detail.preview.ok && detail.membership.ok;
  const groupsGate: WriteGate | undefined = writable ? assignmentsFresh
    ? canWrite(writable, writes, "groups", "promos", "paused_promos", "weekly")
    : { allowed: false, reason: UNAVAILABLE_SAVE } : undefined;
  const switchGate: WriteGate = configurationFresh
    ? canWrite(writable, writes, "campaigns", "enabled") : { allowed: false, reason: UNAVAILABLE_SAVE };
  const captionsFresh = configurationFresh && detail.preview.ok;
  const samples = preview?.captions.map((_, index) => preview.groups.find((row) => row.variant === index));
  const sendingToday = preview?.groups.filter((row) => row.sendsToday).length;
  const pausedRows = preview?.groups.filter((row) => row.paused).length ?? 0;
  const heldBack = preview?.groups.filter(row => !isSideChannelGroupId(row.jid) && !row.sendsToday && !row.paused).length ?? 0;
  const sideNotPosting = preview?.groups.filter(row => isSideChannelGroupId(row.jid) && !row.sendsToday && !row.paused).length ?? 0;
  const retry = () => { if (!pending) startTransition(() => router.refresh()); };
  const notice = (label: string, resource: ReadResource<unknown>, lastAt?: string) =>
    <ReadNotice label={label} resource={resource} lastAt={lastAt} zone={displayZone} retry={retry} pending={pending} />;

  return <>
    <PageHead title={campaign?.source === "console" ? campaign.name : campaignTitle(slug)} meta={campaign
      ? randomDeliveryActive(campaign.randomDelivery) ? `Random delivery ${RANDOM_DELIVERY_WINDOW} · ${campaign.name}` : campaign.enabled
        ? `Runs at ${displaySlotLabel(campaign, displayZone)} ${displayZone} · ${campaign.name}`
        : `Not posting (${campaignOffLabel(campaign)}) — would run at ${displaySlotLabel(campaign, displayZone)} ${displayZone} · ${campaign.name}`
      : "Campaign details are unavailable."}
      help="Statistics use the latest loaded configuration; changes not yet applied are excluded. Data marked out of date may have changed on the bot."
      actions={<Link prefetch={false} className="link" href="/campaigns">All campaigns</Link>} />

    <RandomDeliveryStatus delivery={campaign?.randomDelivery} />
    {campaign?.scheduleStatus === "pending" ? <PageNotice heading="Scheduling pending">Campaign saved. Scheduling is pending; the bot will retry automatically.</PageNotice> : null}
    {notice("Campaign details", detail.campaign, campaignSnapshot?.receivedAt)}
    {writable ? notice("Save availability", detail.writes) : null}
    {writable && campaign ? <CampaignSwitch slug={slug} title={campaignTitle(slug)}
      storeEnabled={campaign.storeEnabled ?? campaign.enabled} cronEnabled={campaign.cronEnabled} gate={switchGate} /> : null}

    {campaign ? <CampaignDelivery slug={slug} mode={campaign.deliveryMode} delivery={campaign.delivery} randomDelivery={randomDeliveryActive(campaign.randomDelivery)}
      gate={configurationFresh ? canSpreadDelivery(writable, writes) : { allowed: false, reason: UNAVAILABLE_SAVE }} /> : null}

    {notice("Campaign preview", detail.preview, previewSnapshot?.receivedAt)}
    <div className="grid grid-stats" style={{ marginBottom: 16 }}>
      <Stat label={campaign?.facebookCount || campaign?.telegramCount ? "WhatsApp groups" : "Groups targeted"} value={campaign?.targetCount ?? "—"}
        note={campaign?.targetCount ? `Each run takes up to about ${Math.round(worstCaseRunSeconds(campaign.targetCount) / 60)} min` : undefined} />
      {campaign?.facebookCount ? <Stat label="Facebook groups" value={campaign.facebookCount}
        note={`Posted one at a time, 2–4 min apart, from ${plural(Object.keys(campaign.facebookAccounts ?? {}).length || 1, "account")}`} /> : null}
      {campaign?.telegramCount ? <Stat label="Telegram chats" value={campaign.telegramCount}
        note={`Posted one at a time, 1–3 min apart, from ${plural(Object.keys(campaign.telegramAccounts ?? {}).length || 1, "account")}`} /> : null}
      <Stat label="Posting today" value={sendingToday ?? "—"} note={preview
        ? `${heldBack} held back by caps${sideNotPosting > 0 ? ` · ${sideNotPosting} not posting today` : ""}${pausedRows > 0 ? ` · ${pausedRows} paused` : ""}` : "Preview unavailable"} />
      <Stat label="Caption variants" value={preview?.captions.length ?? "—"} />
      <Stat label="Ref prefix" value={preview?.tracking.prefix ?? "—"} note={preview?.tracking.label} />
    </div>

    {campaign ? <CampaignImages images={campaign.images} assets={campaign.assets}
      adAssets={detail.adAssets ?? undefined} assetDir={campaignAssetDir(campaign.script)}
      textOnly={writes?.campaignCreation?.picturesOptional === true}
      writable={writable} writeUnavailableReason={campaign.source === "console" ? "Pictures can be uploaded when creating a campaign. Editing the saved picture set is not connected yet." : imageUnavailableReason} /> : <UnavailableSection title="Pictures" />}

    {preview ? <CaptionVariants slug={slug} captions={preview.captions} writable={writable}
      saveUnavailableReason={captionsFresh ? captionUnavailableReason : UNAVAILABLE_SAVE}
      samples={samples!.map((sample) => sample ? { label: groupLabel(sample), ref: sample.ref, caption: sample.caption } : null)} />
      : <UnavailableSection title="Caption variants" />}

    {notice("Group membership", detail.membership, membershipSnapshot?.receivedAt)}
    {preview ? <CampaignGroups slug={slug}
      liveGroups={preview.groups.map(({ caption, cap, ...row }) => row)}
      knownGroups={knownGroups}
      loadChoices={detail.membershipScoped ? loadCampaignGroupChoices : undefined}
      variantCount={preview.captions.length} gate={groupsGate}
      membershipAvailable={detail.membership.ok} membershipLoaded={Boolean(membership)}
      previewAvailable={detail.preview.ok} /> : <UnavailableSection title="Where it goes" />}
  </>;
}
