import { CAMPAIGN_REQUIRES_NONE, campaignDraftError, type CampaignDraft } from "@/src/domains/campaign-create";

/** The campaign details waiting for their captions, kept between the two steps. */
export const CAMPAIGN_DRAFT_KEY = "genaie:campaign-create:v1";
export const CAMPAIGN_CAPTIONS_KEY = "genaie:campaign-create-captions:v1";
/** Group names ride along so stepping back shows the chips, not bare JIDs. */
export type StashedDraft = { version: 1; draft: CampaignDraft; groupNames?: Record<string, string> };

export function parseCampaignDraft(raw: string): { draft: CampaignDraft; groupNames: Record<string, string> } {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object") throw new Error("Invalid campaign draft");
  const stash = value as Record<string, unknown>;
  if (stash.version !== 1) throw new Error("Invalid campaign draft");
  let draft = stash.draft as CampaignDraft;
  // Only restored, unsubmitted details are migrated. A live uncertain request
  // is retained separately by the caption step and replayed byte-for-byte.
  if (draft && typeof draft === "object" && "schedule" in draft) {
    const { schedule: _schedule, ...details } = draft;
    draft = { ...details, requestId: crypto.randomUUID(),
      groups: Array.isArray(details.groups) ? details.groups.map(({ jid, paused }) => ({ jid, ...(paused === undefined ? {} : { paused }) })) : details.groups };
  }
  if (campaignDraftError(draft, undefined, CAMPAIGN_REQUIRES_NONE)) throw new Error("Invalid campaign draft");
  const names = stash.groupNames;
  const groupNames = names && typeof names === "object" && !Array.isArray(names)
    ? Object.fromEntries(Object.entries(names as Record<string, unknown>).filter(([, name]) => typeof name === "string")) as Record<string, string>
    : {};
  return { draft, groupNames };
}

export function parseCampaignCaptions(raw: string): string[] {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object") throw new Error("Invalid captions draft");
  const stash = value as Record<string, unknown>;
  if (stash.version !== 1 || !Array.isArray(stash.captions) ||
      !stash.captions.every((text) => typeof text === "string")) throw new Error("Invalid captions draft");
  return stash.captions as string[];
}
