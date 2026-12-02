"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { PaginatedPicker, type PickerChoice } from "@/app/_components/paginated-picker";
import type { CampaignRow } from "@/src/lib/live-types";

/**
 * Putting a campaign onto the day.
 *
 * Campaigns do not appear on the timeline by themselves: one is created with no
 * posting time at all, and this is where it is given one. The reverse -- the
 * delete control on a bar -- takes a run off the day without touching the
 * campaign, so a campaign can sit in the system unscheduled for as long as the
 * operator likes.
 *
 * Its own component rather than more of `entry-timeline`, which is long enough,
 * and because the picker brings `useLivePage` and a `<dialog>` with it: the
 * timeline's tests mock `use-live` for `notifyLiveChange` alone, and every test
 * that merely renders the card would otherwise have to stub a live page and
 * `showModal` as well.
 */
export function AddCampaigns({ exclude, disabled, reason, onAdd }: {
  /** Slugs already on the timeline, draft bars included. */
  exclude: string[];
  disabled?: boolean;
  /** Why adding is unavailable, for the button's title. */
  reason?: string;
  onAdd: (rows: CampaignRow[]) => void;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn" disabled={disabled} title={reason}
      onClick={() => setOpen(true)}><Plus size={16} aria-hidden /> Add campaigns</button>
    {/* Mounted only while open, so the campaigns page is never fetched for an
        operator who is only reading the day. */}
    {open ? <PaginatedPicker kind="campaigns" exclude={exclude} close={() => setOpen(false)}
      choose={(rows: PickerChoice[]) => {
        onAdd(rows.flatMap((row) => row.campaign ? [row.campaign] : []));
        setOpen(false);
      }}>
      <p className="card-note">Each campaign is added at the first time of day that keeps its
        WhatsApp lines clear. Drag its bar to move it, then save.</p>
    </PaginatedPicker> : null}
  </>;
}
