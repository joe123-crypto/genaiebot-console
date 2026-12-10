/**
 * Group ids for the two channels a campaign can post to.
 *
 * A WhatsApp group is `<digits>[-<digits>]@g.us`. A Facebook group is the
 * group's numeric id or vanity name followed by `@facebook`, with the same rule
 * as the bot's `facebook_lines.GROUP_ID`.
 *
 * Pure and import-free, so client components and server actions share it.
 */
export type GroupChannel = "whatsapp" | "facebook";

export const WHATSAPP_GROUP_ID = /^\d+(?:-\d+)?@g\.us$/;
export const FACEBOOK_GROUP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}@facebook$/;

export function isWhatsAppGroupId(jid: unknown): jid is string {
  return typeof jid === "string" && WHATSAPP_GROUP_ID.test(jid);
}

export function isFacebookGroupId(jid: unknown): jid is string {
  return typeof jid === "string" && FACEBOOK_GROUP_ID.test(jid);
}

/** Any group a campaign can target. */
export function isGroupId(jid: unknown): jid is string {
  return isWhatsAppGroupId(jid) || isFacebookGroupId(jid);
}

export function channelOf(jid: string): GroupChannel {
  return jid.endsWith("@facebook") ? "facebook" : "whatsapp";
}

/** The group's own address on Facebook. */
export function facebookGroupUrl(jid: string): string | null {
  return isFacebookGroupId(jid) ? `https://www.facebook.com/groups/${jid.slice(0, -"@facebook".length)}/` : null;
}

/** A Facebook line is `fb-<name>`; WhatsApp lines never use that prefix. */
export function isFacebookLine(account: string | null | undefined): boolean {
  return typeof account === "string" && account.startsWith("fb-");
}
