/** Vite preview only: the production server action is replaced by this module
 * in random-delivery-preview.mjs. No real bot or workspace is contacted. */
import type { ScheduleEntriesRequest } from "@/src/lib/types";
import type { SaveScheduleEntriesOutcome } from "@/app/schedule/actions";

export async function addRandomRunnerCampaignAction(input: ScheduleEntriesRequest): Promise<SaveScheduleEntriesOutcome> {
  const response = await fetch("/__preview/runner", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  return response.json();
}
