import type { Tracking } from "@/src/lib/types";

export const CAMPAIGN_IMAGE_BYTES = 6 * 1024 * 1024;
export const CAMPAIGN_IMAGE_ACCEPT = "image/jpeg,image/png";
/** The bot caches a picture as `<64-char digest>-<filename>` in one path
 *  component and writes it through a `.<pid>.<hex>.tmp` sibling, so a filename
 *  long enough to push that past the filesystem's 255-byte limit makes every
 *  send of the campaign fail before it posts anything -- which is what a
 *  picture named after its whole advert once did. This leaves ~70 bytes spare
 *  and still reads as a name in the bot's run log. */
export const CAMPAIGN_IMAGE_NAME_MAX = 96;
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
export const CAMPAIGN_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
export type CampaignImageUpload = {
  filename: string; key: string; sha256: string; bytes: number;
  contentType: "image/jpeg" | "image/png";
};
export type NewCampaign = {
  requestId: string; slug: string; name: string; enabled: boolean;
  captions: string[]; images: CampaignImageUpload[];
  /** Absent for a campaign created unscheduled: it posts nothing until the Day
   *  timeline gives it a run. Still sent to a bot that does not report
   *  `campaignCreation.unscheduled`, which refuses a request without one. */
  schedule?: { time: string; timezone: string; weekdays: number[] };
  groups: { jid: string; weekdays?: number[]; paused?: boolean }[];
  tracking?: Tracking; comment?: string; weeklyComment?: string;
  /** No run timeout: the bot derives it from the group count, so a campaign's
   *  run gets as long as its groups need. */
  failureAlertTo?: string;
};
/** Everything the create form collects; captions are written in the caption step. */
export type CampaignDraft = Omit<NewCampaign, "captions">;
export type CreateCampaignResult = { slug: string; scheduling: "ready" | "pending"; warning?: string };
export type CreateCampaignOutcome = ({ ok: true } & CreateCampaignResult) | {
  ok: false; detail: string;
  /** Unknown outcomes must be recovered using the exact submitted payload. */
  outcome: "not-created" | "unknown";
};
/** The stored name for an uploaded picture: the operator's own filename where
 *  it is usable, else one built from the digest. Shared with the create form so
 *  what it uploads is exactly what `uploadError` accepts. */
export function campaignImageFilename(name: string, sha256: string, contentType: CampaignImageUpload["contentType"]) {
  const extension = contentType === "image/png" ? "png" : "jpg";
  const safe = name.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "")
    .replace(/\.(jpg|jpeg|png)$/i, (suffix) => suffix.toLowerCase());
  // Room for the extension is taken off the cut, not added back after it, so a
  // trimmed name still fits the budget rather than overshooting it and falling
  // back to the digest.
  const fitted = safe.length > CAMPAIGN_IMAGE_NAME_MAX
    ? `${safe.slice(0, CAMPAIGN_IMAGE_NAME_MAX - extension.length - 1).replace(/[.\-_]+$/, "")}.${extension}`
    : safe;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*\.(jpg|jpeg|png)$/.test(fitted) && fitted.length <= CAMPAIGN_IMAGE_NAME_MAX
    ? fitted : `image-${sha256.slice(0, 12)}.${extension}`;
}
export function campaignSlug(name: string) {
  const slug = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64).replace(/-$/, "");
  return slug === "new" ? "new-campaign" : slug;
}
function weekdays(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 7 &&
    new Set(value).size === value.length && value.every((day) => Number.isInteger(day) && day >= 0 && day <= 6);
}
/** Where a workspace's pictures sit in R2: `workspaces/<workspace>/campaigns/`,
 *  the same tree its documents have in Firestore. The bot also still names two
 *  older shapes, `ads/` and `w/<workspace>/ads/`, until it has moved its
 *  pictures; they stay accepted here so an older bot keeps working meanwhile.
 *  (That `ads` was a folder name, never the WhatsApp line called `ads`.) */
export const KEY_PREFIX = /^(?:workspaces\/[A-Za-z0-9_-]{6,40}\/campaigns\/|(?:w\/[A-Za-z0-9_-]{6,40}\/)?ads\/)$/;

/** The prefix a bot will accept new pictures under: the one it reports, or
 *  undefined when it reports none this console can use. */
export function keyPrefixOf(writes: { campaignCreation?: { keyPrefix?: string | null } } | undefined): string | undefined {
  const reported = writes?.campaignCreation?.keyPrefix;
  return typeof reported === "string" && KEY_PREFIX.test(reported) ? reported : undefined;
}

/**
 * Why one picture cannot be uploaded or created, or undefined. With a
 * `keyPrefix` (the server, which knows the bot's) the key must sit exactly
 * under it; without one (a browser draft) any shape the bot accepts will do,
 * and the server and the bot both check the exact prefix again.
 */
export function uploadError(value: unknown, slug: string, keyPrefix?: string): string | undefined {
  if (!value || typeof value !== "object") return "Choose a JPEG or PNG picture.";
  const image = value as CampaignImageUpload;
  if (!["image/jpeg", "image/png"].includes(image.contentType)) return "Pictures must be JPEG or PNG.";
  if (!Number.isInteger(image.bytes) || image.bytes <= 0 || image.bytes > CAMPAIGN_IMAGE_BYTES) return "Each picture must be between 1 byte and 6 MiB.";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.(jpg|jpeg|png)$/i.test(image.filename)) return "Picture filenames must use letters, numbers, dots, dashes or underscores and end in .jpg or .png.";
  if (image.filename.length > CAMPAIGN_IMAGE_NAME_MAX) return `Picture filenames must be at most ${CAMPAIGN_IMAGE_NAME_MAX} characters, so the bot can cache the picture.`;
  if (!/^[a-f0-9]{64}$/.test(image.sha256)) return "The picture checksum is invalid.";
  const extension = image.contentType === "image/png" ? "png" : "jpg";
  const tail = `${slug}/${image.sha256}.${extension}`;
  if (typeof image.key !== "string" || !image.key.endsWith(tail)) return "The picture does not belong to this campaign.";
  const prefix = image.key.slice(0, image.key.length - tail.length);
  if (!KEY_PREFIX.test(prefix) || (keyPrefix !== undefined && prefix !== keyPrefix)) return "The picture does not belong to this campaign.";
}
/** Whether a new campaign must have pictures, groups and a posting time. */
export type CampaignRequirements = { pictures: boolean; groups: boolean; schedule: boolean };
/** What an older bot needs: all three. */
export const CAMPAIGN_REQUIRES_ALL: CampaignRequirements = { pictures: true, groups: true, schedule: true };
/** The shape alone, for a stashed draft; the create step checks the bot's rule. */
export const CAMPAIGN_REQUIRES_NONE: CampaignRequirements = { pictures: false, groups: false, schedule: false };

/**
 * What this bot needs a new campaign to have. A bot saves one without pictures
 * (it posts the caption as text), groups (added from the campaign's page) or a
 * posting time (the Day timeline gives it one) only once it says so; one that
 * says nothing is read as needing all three.
 */
export function campaignRequirements(writes: { campaignCreation?: { picturesOptional?: boolean; groupsOptional?: boolean; scheduleOptional?: boolean } } | undefined): CampaignRequirements {
  return { pictures: writes?.campaignCreation?.picturesOptional !== true, groups: writes?.campaignCreation?.groupsOptional !== true,
    schedule: writes?.campaignCreation?.scheduleOptional !== true };
}

/** Everything but the captions, which the create form collects on its own. */
export function campaignDraftError(value: unknown, keyPrefix?: string, required: CampaignRequirements = CAMPAIGN_REQUIRES_ALL): string | undefined {
  if (!value || typeof value !== "object") return "The campaign could not be read.";
  const campaign = value as CampaignDraft;
  if (typeof campaign.requestId !== "string" || !/^[a-f0-9-]{36}$/.test(campaign.requestId)) return "The creation request ID is invalid.";
  if (typeof campaign.slug !== "string" || (!CAMPAIGN_SLUG.test(campaign.slug) || campaign.slug === "new")) return "Enter a name containing letters or numbers (campaign IDs have at most 64 characters).";
  if (typeof campaign.name !== "string" || !campaign.name.trim() || campaign.name.length > 120) return "Enter a campaign name of at most 120 characters.";
  if (typeof campaign.enabled !== "boolean") return "Enabled must be on or off.";
  if (!Array.isArray(campaign.images) || campaign.images.length > 20 || (required.pictures && !campaign.images.length)) {
    return required.pictures ? "Choose between 1 and 20 pictures." : "Choose at most 20 pictures.";
  }
  for (const image of campaign.images) { const error = uploadError(image, campaign.slug, keyPrefix); if (error) return error; }
  if (new Set(campaign.images.map((image) => image.filename)).size !== campaign.images.length || new Set(campaign.images.map((image) => image.key)).size !== campaign.images.length) return "Remove duplicate pictures or filenames.";
  // A campaign may carry no schedule at all; when it does carry one, every
  // rule still applies. `required.schedule` is what makes it mandatory against
  // a bot that cannot store a campaign without one.
  if (campaign.schedule !== undefined) {
    if (!campaign.schedule || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(campaign.schedule.time) || !weekdays(campaign.schedule.weekdays)) return "Choose a posting time and at least one weekday.";
    try { if (!campaign.schedule.timezone) return "Choose a timezone."; new Intl.DateTimeFormat("en", { timeZone: campaign.schedule.timezone }); } catch { return "Enter a valid timezone, such as Africa/Harare."; }
  } else if (required.schedule) return "Choose a posting time and at least one weekday.";
  // No upper bound: the bot gives a bigger campaign a longer run rather than a
  // ceiling. The 60 KiB request cap below still bounds one request.
  if (!Array.isArray(campaign.groups) || (required.groups && !campaign.groups.length) || new Set(campaign.groups.map((group) => group?.jid)).size !== campaign.groups.length) {
    return required.groups ? "Select at least one active group, each only once." : "Select each group only once.";
  }
  for (const group of campaign.groups) {
    if (!group || typeof group.jid !== "string" || !/^[0-9-]+@g\.us$/.test(group.jid)) return "A selected group ID is invalid.";
    if (group.paused !== undefined && typeof group.paused !== "boolean") return "A group pause must be on or off.";
    // With no campaign schedule there are no campaign weekdays for a group's to
    // be a subset of, which is why the bot refuses the pair outright.
    if (group.weekdays !== undefined && !campaign.schedule) return "A campaign with no posting time cannot restrict a group to weekdays.";
    if (group.weekdays !== undefined && (!weekdays(group.weekdays) || group.weekdays.some((day) => !campaign.schedule!.weekdays.includes(day)))) return "Group weekdays must be a nonempty subset of the campaign weekdays.";
  }
  if (campaign.failureAlertTo && !/^\+[1-9][0-9]{6,14}$/.test(campaign.failureAlertTo)) return "Use an international phone number for failure alerts.";
  if (campaign.tracking !== undefined) {
    if (!campaign.tracking || typeof campaign.tracking !== "object" || Array.isArray(campaign.tracking) || typeof campaign.tracking.prefix !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(campaign.tracking.prefix)) return "Enter a tracking prefix using letters, numbers or dashes, or leave tracking blank.";
    for (const [key, text] of Object.entries(campaign.tracking)) if (!["prefix", "label", "number", "prefill", "link_line"].includes(key) || typeof text !== "string" || text.length > 1000) return "Tracking settings contain an invalid value.";
    if (campaign.tracking.number && !/^\+[1-9][0-9]{6,14}$/.test(campaign.tracking.number)) return "Use an international contact phone number.";
  }
  for (const field of ["comment", "weeklyComment"] as const) if (campaign[field] !== undefined && (typeof campaign[field] !== "string" || campaign[field]!.length > 2000)) return "Notes must be at most 2000 characters.";
}
/** The same checks run in the form and on the server; the bot checks again. */
export function campaignCreateError(value: unknown, keyPrefix?: string, required: CampaignRequirements = CAMPAIGN_REQUIRES_ALL): string | undefined {
  const invalid = campaignDraftError(value, keyPrefix, required);
  if (invalid) return invalid;
  const campaign = value as NewCampaign;
  if (!Array.isArray(campaign.captions) || !campaign.captions.length || campaign.captions.some((caption) => typeof caption !== "string" || !caption.trim())) return "Enter text for every caption and keep at least one variant.";
  if (new TextEncoder().encode(JSON.stringify(campaign)).length > 60 * 1024) return "The campaign configuration is too large. Shorten the captions or notes.";
}
