import { keyPrefixOf } from "@/src/domains/campaign-create";
import type { ActionCapabilities, WriteCapabilities } from "@/src/lib/types";

/**
 * Whether a control may change something, and if not, why -- in words a screen
 * can show beside the disabled control.
 *
 * Two parties have to agree before anything is written. The console has its own
 * switch (`CONSOLE_WRITES`), which is what keeps an unauthenticated console
 * read-only. The bot reports, through `overview.writes`, whether it holds a write
 * key and exactly which fields its writer accepts. Gating on the bot's own list
 * is what keeps this console from ever offering an edit the bot will refuse: a
 * field the writer does not know yet (captions, before their patch lands) simply
 * shows as unavailable, with the reason, instead of failing on save.
 *
 * Pure and free of server imports, so client components can call it with the
 * values their page passed down.
 */
export type WriteGate =
  | { allowed: true; warning?: string }
  | { allowed: false; reason: string };

export const READ_ONLY_REASON = "The console is in read-only mode.";
export const BOT_TOO_OLD_REASON =
  "This bot predates editing from the console. Deploy genaebot with console config writes to edit here.";
export const NO_WRITE_KEY_REASON =
  "The bot has no write key installed, so it cannot save changes yet.";
export const NOT_LIVE_WARNING =
  "Saved changes go to Firestore, but the campaigns still read membership.json, so they will not change what is sent.";

function botGate(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  if (!consoleWrites) return { allowed: false, reason: READ_ONLY_REASON };
  // Absent means an older bot, and that is read as "cannot write" -- never as
  // "everything is writable".
  if (!writes) return { allowed: false, reason: BOT_TOO_OLD_REASON };
  if (!writes.enabled) return { allowed: false, reason: NO_WRITE_KEY_REASON };
  return writes.affectsProduction
    ? { allowed: true }
    : { allowed: true, warning: NOT_LIVE_WARNING };
}

/** Every one of `fields` must be writable: one change that touches several
 *  fields (removing an assignment touches three) is refused as a whole. */
export function canWrite(
  consoleWrites: boolean,
  writes: WriteCapabilities | undefined,
  collection: string,
  ...fields: string[]
): WriteGate {
  const gate = botGate(consoleWrites, writes);
  if (!gate.allowed) return gate;
  const accepted = new Set(writes?.fields[collection] ?? []);
  const missing = fields.filter((field) => !accepted.has(field));
  if (missing.length > 0) {
    return {
      allowed: false,
      reason: `The bot does not accept changes to ${missing.join(", ")} yet.`,
    };
  }
  return gate;
}

export function canDeleteCampaign(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  const gate = botGate(consoleWrites, writes);
  if (!gate.allowed) return gate;
  if (!writes?.affectsProduction) return { allowed: false, reason: "Campaign deletion requires live Firestore configuration." };
  if (!writes.campaignDeletion?.delete) return { allowed: false, reason: writes.campaignDeletion?.reason ?? "Deploy the companion bot update for campaign deletion and picture cleanup." };
  return gate;
}

export function canEditSchedule(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  const gate = botGate(consoleWrites, writes);
  if (!gate.allowed) return gate;
  if (!writes?.affectsProduction) return { allowed: false, reason: "Schedule editing requires live Firestore configuration." };
  if (!writes.scheduleEditing?.edit) return { allowed: false, reason: writes.scheduleEditing?.reason ?? "Deploy the companion bot update for schedule editing to save times here." };
  return gate;
}

export function canSpreadDelivery(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  const gate = canWrite(consoleWrites, writes, "campaigns", "deliveryMode");
  if (!gate.allowed) return gate;
  if (!writes?.affectsProduction || writes.spreadDelivery?.version !== 1 || !writes.spreadDelivery.edit) {
    return { allowed: false, reason: "Deploy the companion bot update for spread delivery before enabling a trial." };
  }
  return gate;
}

export function canEditScheduleEntries(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  const gate = canEditSchedule(consoleWrites, writes);
  if (!gate.allowed) return gate;
  return writes?.scheduleEditing?.entries ? gate : { allowed: false, reason: "Deploy the companion bot update for repeat, pause, skip and delete controls." };
}

export const NO_ACTIONS_REASON =
  "This bot cannot act on WhatsApp groups from the console yet. Deploy genaebot with console group actions to use this.";
export const ACTIONS_OFF_REASON =
  "Group actions are switched off on this bot.";

/**
 * Whether the bot will perform one of the group actions, and if not, why.
 *
 * Gated on `overview.actions` rather than `overview.writes`: leaving a WhatsApp
 * group and clearing a group's local records write no Firestore document, so
 * asking whether the bot holds a write key would hide a working control behind
 * a credential it does not use. Absent means an older bot, read as "cannot".
 */
export function canAct(
  consoleWrites: boolean,
  actions: ActionCapabilities | undefined,
  name: keyof ActionCapabilities,
): WriteGate {
  if (!consoleWrites) return { allowed: false, reason: READ_ONLY_REASON };
  if (name === "joinGroup" && actions?.joinGroup === undefined) {
    return { allowed: false, reason: "Deploy the companion bot update to join WhatsApp groups." };
  }
  if (name === "removeDiscovery" && actions?.removeDiscovery === undefined) {
    return { allowed: false, reason: "Deploy the companion bot update to remove discovered groups." };
  }
  if (!actions) return { allowed: false, reason: NO_ACTIONS_REASON };
  if (!actions[name]) return { allowed: false, reason: ACTIONS_OFF_REASON };
  return { allowed: true };
}

export function canDelete(
  consoleWrites: boolean,
  writes: WriteCapabilities | undefined,
  collection: string,
): WriteGate {
  const gate = botGate(consoleWrites, writes);
  if (!gate.allowed) return gate;
  if (!writes?.delete.includes(collection)) {
    return { allowed: false, reason: `The bot does not delete ${collection}.` };
  }
  return gate;
}

export function canDeleteLine(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  const gate = botGate(consoleWrites, writes);
  if (!gate.allowed) return gate;
  if (!writes?.affectsProduction) return { allowed: false, reason: "Deleting a line requires live Firestore configuration." };
  return writes.lineDeletion?.delete ? gate : { allowed: false, reason: writes.lineDeletion?.reason ??
    "Deploy the companion bot update for permanent line deletion." };
}


/**
 * Whether a linked line can be given the configuration document that makes it
 * usable. Separate from linking itself, which is the gateway's business and is
 * gated only on the console's own switch: against a bot that cannot create the
 * document, the operator can still link a line -- the screen just says why
 * nothing can be assigned to it yet.
 */

export function canCreateLine(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  const gate = botGate(consoleWrites, writes);
  if (!gate.allowed) return gate;
  if (!writes?.affectsProduction) return { allowed: false, reason: "Adding a line requires live Firestore configuration." };
  if (!writes.lineCreation?.create) {
    return { allowed: false, reason: writes.lineCreation?.reason ??
      "Deploy the companion bot update so a linked line can be added to the configuration." };
  }
  // The document is created from its number, so that field has to be accepted.
  return canWrite(consoleWrites, writes, "lines", "number");
}

/** Creation saves live campaign content without creating a schedule. */
export function canCreateCampaign(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  const gate = botGate(consoleWrites, writes);
  if (!gate.allowed) return gate;
  if (!writes?.affectsProduction) return { allowed: false, reason: "Campaign creation requires the bot to use live Firestore configuration." };
  const support = writes.campaignCreation;
  if (!support?.create || !support.scheduleOptional) return { allowed: false, reason: "Deploy the companion bot update for creating campaigns without a schedule." };
  if (!support.images) return { allowed: false, reason: "Campaign creation requires R2 images on the bot. Set GENAIE_AD_ASSETS_SOURCE=r2 and GENAIE_AD_ASSETS_BASE_URL to the bucket's public HTTPS URL." };
  return { allowed: true };
}

/**
 * Creation on a workspace's bot: everything `canCreateCampaign` needs, plus the
 * bot saying it serves this very workspace and naming where its pictures go.
 * A bot started with another GENAIE_WORKSPACE_ID, or none, creates nothing.
 */
export function canCreateInWorkspace(consoleWrites: boolean, writes: WriteCapabilities | undefined, workspaceId: string): WriteGate {
  const gate = canCreateCampaign(consoleWrites, writes);
  if (!gate.allowed) return gate;
  if (writes?.workspace !== workspaceId) {
    return { allowed: false, reason: "This bot is not set up for your workspace. Check its GENAIE_WORKSPACE_ID before creating campaigns." };
  }
  const prefix = keyPrefixOf(writes);
  if (!prefix) return { allowed: false, reason: "The bot reports no usable picture location. Check its GENAIE_WORKSPACE_ID." };
  // A workspace-scoped prefix must be this workspace's own; only the shared
  // legacy `ads/` names no workspace at all.
  if (prefix !== "ads/" && prefix !== `workspaces/${workspaceId}/campaigns/` && prefix !== `w/${workspaceId}/ads/`) {
    return { allowed: false, reason: "The bot would put pictures in another workspace's folder. Check its GENAIE_WORKSPACE_ID." };
  }
  return gate;
}

/** Adding selected weekdays requires the newer entry contract. */
export function canAddScheduleEntry(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  const gate = canEditScheduleEntries(consoleWrites, writes);
  if (!gate.allowed) return gate;
  return writes?.scheduleEditing?.weekdays ? gate : { allowed: false, reason: "Deploy the companion bot update to add campaigns with posting weekdays." };
}

export function canRandomDelivery(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  const gate = canWrite(consoleWrites, writes, "settings", "random_delivery_enabled");
  if (!gate.allowed) return gate;
  const capability = writes?.randomDelivery;
  if (!writes?.affectsProduction || capability?.version !== 1 || !capability.edit || !Array.isArray(capability.channels) ||
      !["whatsapp", "facebook", "telegram"].every(channel => capability.channels?.includes(channel))) {
    return { allowed: false, reason: "Deploy the companion bot update for random delivery across all three platforms." };
  }
  return gate;
}

export function canBalanceDelivery(consoleWrites: boolean, writes: WriteCapabilities | undefined): WriteGate {
  const gate = canRandomDelivery(consoleWrites, writes);
  if (!gate.allowed) return gate;
  if (writes?.randomDelivery?.balance !== true) {
    return { allowed: false, reason: "Update the companion bot to balance account workloads." };
  }
  return canWrite(consoleWrites, writes, "settings", "random_delivery_balance_enabled");
}
