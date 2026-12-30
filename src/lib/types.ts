/** Shapes the console reads. They mirror genaebot's own vocabulary exactly:
 *  a group's `status` gates generation, `promos` is intent kept even while
 *  paused, and `account` names the WhatsApp line that posts there. */

export type GroupStatus = "active" | "on-hold" | "admin-only" | "not-a-member";
export type ActivityTier = "busy" | "normal" | "quiet";
export type GroupSource = "whatsapp" | "facebook" | "telegram" | "operator" | "git" | null;

/** Observations only: these never drive targeting or advertising caps. */
export type GroupMetrics = {
  dailyMessageCount: number | null;
  windowStart: string;
  asOf: string;
  coverage: "complete" | "partial" | "unavailable";
  memberCount: number | null;
  memberCountObservedAt: string | null;
};

export type Group = {
  jid: string;
  name: string | null;
  source: GroupSource;
  status: GroupStatus;
  activity: ActivityTier;
  account: string;
  memberAccounts?: string[];
  preferredAccount?: string | null;
  postingAccount?: string | null;
  canPost?: boolean;
  dailyCapOverride: number | null;
  promos: string[];
  /** Campaigns this group stays assigned to but is paused for: they neither post
   *  to it nor take one of its daily cap turns. Absent from an older bot. */
  pausedPromos?: string[];
  weekly: Record<string, string[]>;
  note: string | null;
  /** Posts a day, not campaigns: cap 4 is four ads, whichever campaigns and
   *  schedule entries they come from. */
  cap: number | null;
  replyScore: number | null;
  allowedToday: string[];
  /** Each post today's rotation gave this group, as `campaign:entry` -- what
   *  `allowedToday` loses by naming a campaign once however many times it
   *  posts. Absent from a bot that predates post caps. */
  allowedSlots?: string[];
  /** The ads this group has actually had today, and which campaign and entry
   *  took each one. `capRemaining` 0 means it takes no more, whatever the
   *  rotation planned. Absent from a bot that predates post caps, where a
   *  screen says nothing about usage rather than claiming none. */
  postsToday?: number;
  capRemaining?: number | null;
  postedBy?: Record<string, number>;
  /** How the group's allowance is shared out, present only when its cap holds
   *  a campaign back. Absent from an older bot, which leaves the screen saying
   *  a campaign is held back today without saying when it returns. */
  rotation?: GroupRotation | null;
  /** Absent on bot versions before group telemetry. */
  metrics?: GroupMetrics;
};

/** The rotation behind a capped group's chips: how long one full turn takes,
 *  and, for each campaign held back today, the next day it posts.
 *
 *  `cycleDays` counts the group's scheduled POSTS, so a campaign running two
 *  entries lengthens the cycle it shares. A campaign is named by its earliest
 *  held post, because the chip says when that campaign posts here again, not
 *  which of its entries does.
 *
 *  `nextDay` is empty when the operator has switched the rotation off -- then
 *  the posts past the cap do not happen until it is switched back on, and there
 *  is no day to name. */
export type GroupRotation = {
  cycleDays: number;
  nextDay: Record<string, string>;
};

export type Tracking = {
  prefix?: string;
  label?: string;
  number?: string;
  prefill?: string;
  link_line?: string;
};

/**
 * One picture of a campaign's, as the bot's asset index reports it.
 *
 * `url` is absent when the bot has no address configured to serve the bytes
 * from: the index still names the picture, which is a different thing from the
 * campaign having none, so the tile says so rather than disappearing.
 */
export type CampaignAsset = {
  filename: string;
  url?: string | null;
  sha256: string;
  bytes: number;
  contentType: string;
  rank: number | null;
};

/** Where the pictures come from, and whether anything could be read. Reported
 *  once per payload rather than per campaign: a failed index read is one fact
 *  about the bot, not ten facts about ten campaigns. */
export type AdAssets = {
  /** What a RUN attaches today: `repo` is the copy baked into the bot's
   *  container, `r2` the one the index names. They are the same bytes while
   *  the index matches the checkout, which is what `lastCheck` compares. */
  mode: string;
  /** Where the index came from. `mirror` is the copy committed to the bot's
   *  repository, which it falls back to when Firestore cannot be read and no
   *  snapshot has been written: deploy-time truth, so an index edited since
   *  the last deploy is not in it. */
  source: "firestore" | "snapshot" | "mirror" | null;
  fetchedAt: string | null;
  /** Why there are no pictures, when there are none. Shown verbatim: it is the
   *  bot's own account of what it could not read. */
  note: string | null;
};

export type RandomDelivery = {
  balance?: { enabled: boolean; revision: string; active: boolean | null };
  /** The worker's current routes, keyed exactly as byAccount. */
  workload?: Record<string, { assigned: number; available: boolean | null }>;
  enabled: boolean;
  revision: string;
  effectiveMode: "fixed" | "random";
  status: "ready" | "pending";
  timezone: "Africa/Harare";
  windowStart: "05:00";
  windowEnd: "22:00";
  destinationGapMinutes: 30;
  nextDispatchAt: string | null;
  counts: Record<string, number>;
  byCampaign: Record<string, Record<string, number>>;
  byPlatform: Record<string, Record<string, number>>;
  byAccount: Record<string, Record<string, number>>;
};

export type DeliveryMode = "standard" | "spread";
export type DeliveryWindow = {
  mode: "spread";
  occurrence: string;
  startAt: string;
  endAt: string;
  windowSeconds: number;
  lineWorkload: Record<string, number>;
  estimatedFinishByLine: Record<string, string>;
  pendingCount: number;
  deferredCount: number;
  uncertainCount: number;
  insufficientCapacity: boolean;
};

export type Campaign = {
  slug: string;
  name: string;
  /** Whether the campaign actually posts: on only if both switches below are.
   *  False when either is off -- it is still declared and still has copy. */
  enabled: boolean;
  /** The operator's own switch in Firestore, and the one a toggle edits. */
  storeEnabled?: boolean;
  /** Whether the manifest registers a cron at all. Read-only here: no toggle can
   *  create a cron, so a screen must not pretend one can. Both absent from a bot
   *  older than the console's config writes. */
  cronEnabled?: boolean;
  /** Bot-normalized occurrence on the requested Schedule date. */
  scheduleMinutes?: number | null;
  scheduleStatus?: "ready" | "pending";
  scheduleEdit?: ScheduleEdit;
  randomDelivery?: RandomDelivery;
  deliveryMode?: DeliveryMode;
  delivery?: DeliveryWindow;
  cron: string;
  hour: number | null;
  minute: number | null;
  timezone: string;
  installer: string;
  script: string;
  failureAlertTo: string;
  legacyNames: string[];
  timeoutSeconds: number;
  captions: string[];
  tracking: Tracking;
  /** The basenames the campaign's own `post_ad.py` declares, in the order the
   *  bot rotates them. Still the list a screen shows. */
  images: string[];
  /** What the bot's asset index says those pictures are, joined to `images` by
   *  filename. Absent from a bot older than the index read, which reads as "no
   *  preview" and never as "no pictures". */
  assets?: CampaignAsset[];
  targetCount: number;
  weeklyCount: number;
  accounts: Record<string, number>;
  /** Facebook groups the campaign posts to, beside `targetCount`'s WhatsApp
   *  ones, and how many each Facebook account posts. Absent from a bot without
   *  Facebook groups, or with them switched off. */
  facebookCount?: number;
  facebookAccounts?: Record<string, number>;
  /** The same for Telegram chats and the Telegram accounts posting to them. */
  telegramCount?: number;
  telegramAccounts?: Record<string, number>;
  source: "git" | "console";
  error: string | null;
};

export type LineAccount = {
  id: string;
  number: string;
  isContact: boolean;
};

/**
 * Phase 2 of genaebot's move off membership.json: whether a run also reads
 * Firestore and compares the two, and what the newest comparison found. The
 * bridge has served this since the shadow landed; the console ignored it,
 * which meant the drift signal the bot deliberately surfaces reached nobody.
 */
export type ShadowCheck = {
  checkedAt: string;
  /** `exact` from a snapshot proves less than `exact` from a live read, which
   *  is why `source` is reported beside the status rather than folded into it. */
  status: "exact" | "drift" | "unavailable" | "error";
  source: "firestore" | "snapshot" | null;
  degraded: string | null;
  problems: string[];
  notes: string[];
};

export type ConfigShadow = {
  /** `file` is today's behaviour; `shadow` also reads Firestore and compares. */
  mode: string;
  /** Set when GENAIE_CONFIG_SOURCE asked for something not honoured yet. */
  warning: string | null;
  lastCheck: ShadowCheck | null;
};

/**
 * What the bot will accept from the console, reported by the writer itself so a
 * screen cannot offer an edit the bot is going to refuse. `fields` and `delete`
 * are its `EDITABLE` / `DELETABLE` verbatim.
 */
/** What the bot will DO to a group, as opposed to change about it: take the
 *  account's number out of the WhatsApp group, and forget what it stored about
 *  it. Reported apart from WriteCapabilities because neither writes Firestore,
 *  so neither depends on the write key. Absent from an older bot. */
export type ActionCapabilities = {
  leaveGroup: boolean;
  clearRecords: boolean;
  removeDiscovery?: boolean;
  joinGroup?: boolean;
};

export type WriteCapabilities = {
  groupRoster?: 1;
  /** Whether the bot's console API holds a write key at all. */
  enabled: boolean;
  /** Whether a saved change reaches the campaigns. False before the Firestore
   *  cutover: a write would land in the store while runs still read the file. */
  affectsProduction: boolean;
  fields: Record<string, string[]>;
  delete: string[];
  /** The workspace this bot is pinned to (GENAIE_WORKSPACE_ID); null when it
   *  is not pinned, absent from a bot older than workspaces. */
  workspace?: string | null;
  /** keyPrefix: where this bot's new pictures go in R2,
   *  `workspaces/<id>/campaigns/` (older bots: `ads/` or `w/<id>/ads/`); null or
   *  absent means it has nowhere to put them, and creating with pictures is off. */
  /** `picturesOptional` / `groupsOptional`: the bot saves a campaign without
   *  them (no pictures posts the caption as text). Absent means required. */
  campaignCreation?: { create: boolean; images: boolean; scheduling: boolean; scheduleOptional?: boolean; keyPrefix?: string | null;
    picturesOptional?: boolean; groupsOptional?: boolean };
  campaignDeletion?: { delete: boolean; reason?: string };
  scheduleEditing?: { edit: boolean; entries?: boolean; weekdays?: boolean; reason?: string };
  spreadDelivery?: { version: 1; edit: boolean };
  randomDelivery?: { version: 1; edit: boolean; channels: string[]; balance?: boolean };
  /** Whether the bot's writer will CREATE a `lines` document. Absent from a bot
   *  whose writer still refuses to, which is read as "cannot". */
  lineCreation?: { create: boolean; reason?: string };
  lineDeletion?: { delete: boolean; reason?: string };
};

export type ScheduleEdit = {
  revision: string;
  editable: boolean;
  reason?: string;
  status: "ready" | "pending";
  confirmedMinutes: number | null;
};

export type ScheduleChange = { slug: string; time: string; expectedRevision: string };
export type ScheduleRequest = { date: string; timezone: string; changes: ScheduleChange[] };
export type ScheduleSaveResult = {
  campaigns: { slug: string; minutes: number; scheduleEdit: ScheduleEdit }[];
};

export type ScheduleEntryState = { minutes: number; paused: boolean; skipped: boolean; deleted: boolean };
export type ScheduleEntry = {
  /** False for a saved entry whose recurrence excludes the requested day. */
  occursOnDate?: boolean;
  entryId: string;
  paused: boolean;
  skipped: boolean;
  deleted: boolean;
  campaignEnabled: boolean;
  recurrence: { timezone: string; weekdays: number[] };
  confirmed: ScheduleEntryState | null;
};
export type ScheduleEntryChange = {
  slug: string;
  entryId: string;
  expectedRevision: string;
  create: boolean;
  /** Creation only; omitted by legacy daily-repeat clients. */
  weekdays?: number[];
  time: string;
  paused: boolean;
  skipped: boolean;
  deleted: boolean;
};
export type ScheduleEntriesRequest = {
  operationId: string;
  date: string;
  timezone: string;
  changes: ScheduleEntryChange[];
};
export type ScheduleEntriesResult = {
  operationId: string;
  entries: (Pick<import("@/src/domains/schedule").DaySlot, "slug" | "minutes" | "time" | "scheduleEdit"> & ScheduleEntry)[];
};

export type CampaignDeletion = {
  slug: string;
  name: string;
  cleanup: "pending" | "complete";
  detail?: string;
};

/** The settings every group's daily allowance derives from, in the shape a
 *  form edits them. */
export type CapSettings = {
  enabled: boolean;
  /** Whether a capped group's campaigns take turns. Absent from a bot that
   *  predates the switch, where they always do -- so every read of this goes
   *  through `?? true`, never a bare truthiness check. */
  rotation?: boolean;
  defaultActivity: string;
  bands: Record<string, [number, number]>;
};

export type Overview = {
  date: string;
  groupsByStatus: Partial<Record<GroupStatus, number>>;
  groupTotal: number;
  campaignTotal: number;
  plannedSendsToday: number;
  accounts: LineAccount[];
  capsEnabled: boolean;
  /** Absent from a bridge older than the shadow work, so optional: this one is
   *  safe to miss, unlike `enabled`, because nothing reads it as a decision. */
  configShadow?: ConfigShadow;
  /** Absent from a bot older than the console's config writes. That is read as
   *  "this bot cannot be written to", never as "everything is writable". */
  writes?: WriteCapabilities;
  actions?: ActionCapabilities;
  capSettings?: CapSettings;
  randomDelivery?: RandomDelivery;
  campaigns: Campaign[];
  deletedCampaigns?: string[];
};

export type PreviewRow = {
  jid: string;
  name: string | null;
  account: string;
  contactNumber: string | null;
  ref: string | null;
  variant: number | null;
  caption: string | null;
  cap: number | null;
  /** Still assigned, but paused for this campaign. The row is listed anyway --
   *  this is where a pause is resumed from -- and `sendsToday` is false. */
  paused?: boolean;
  sendsToday: boolean;
  allowedToday: string[];
  /** The group's day, for telling "not this campaign's turn" (the rotation,
   *  which `nextDay` dates) from "the group is full" (`capRemaining` 0, and no
   *  campaign posts there again today). Absent from a bot that predates post
   *  caps. */
  postsToday?: number;
  capRemaining?: number | null;
  /** When this campaign's turn in this group comes round again, for a row the
   *  cap holds back today. Null when there is no day to name -- it posts today,
   *  the group is not capped, or turns are off and it never returns. Absent
   *  from a bot that predates the rotation look-ahead. */
  nextDay?: string | null;
  weekly: string[];
};

/** What the bot reports after a config write (or a dry run of one). */
export type WriteResult = {
  collection: string;
  id: string;
  change: "created" | "updated" | "unchanged" | "deleted";
  fields: string[];
  warnings: string[];
  /** The audit document the change was committed with; null for a dry run or a
   *  change that changed nothing. */
  audit: string | null;
};

export type CampaignPreview = {
  slug: string;
  enabled: boolean;
  captions: string[];
  tracking: Tracking;
  groups: PreviewRow[];
};

/** The groups payload carries the switched-off campaigns alongside the rows,
 *  so a screen can tell "this campaign is off" from "today's cap held it back"
 *  without also fetching the campaigns route. */
export type GroupContext = Pick<Overview, "accounts" | "capSettings" | "writes" | "actions" | "randomDelivery"> & {
  campaigns: Pick<Campaign, "slug" | "name" | "enabled">[];
};

export type RosterStatus = { version: 1; revision: string; observedAt: string; validUntil: string;
  lines: Record<string, "posting" | "paused"> };

export type GroupsPayload = {
  roster?: RosterStatus;
  context?: GroupContext;
  date: string;
  disabledPromos: string[];
  groups: Group[];
  /** Optional for compatibility with bot versions before automatic discovery. */
  discoveredGroups?: DiscoveredGroup[];
  groupDiscovery?: GroupDiscovery;
};

export type DiscoveredGroup = {
  jid: string;
  name: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  accounts: { accountId: string; firstSeenAt: string; lastSeenAt: string }[];
  metrics?: GroupMetrics;
};

export type GroupDiscovery = {
  enabled: boolean;
  accounts: {
    accountId: string;
    status: "waiting" | "ok" | "stale" | "error" | "disabled";
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
  }[];
};
