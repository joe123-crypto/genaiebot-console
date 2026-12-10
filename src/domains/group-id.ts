/**
 * Group ids for the channels a campaign can post to.
 *
 * A WhatsApp group is `<digits>[-<digits>]@g.us`. A Facebook group is the
 * group's numeric id or vanity name followed by `@facebook`, with the same rule
 * as the bot's `facebook_lines.GROUP_ID`. A Telegram chat is its marked id
 * (`-<id>` for a basic group, `-100<id>` for a supergroup or channel) followed
 * by `@telegram`, as the bot's `telegram_lines.GROUP_ID`.
 *
 * Pure and import-free, so client components and server actions share it.
 */
export type GroupChannel = "whatsapp" | "facebook" | "telegram";

export const WHATSAPP_GROUP_ID = /^\d+(?:-\d+)?@g\.us$/;
export const FACEBOOK_GROUP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}@facebook$/;
export const TELEGRAM_GROUP_ID = /^-\d{1,20}@telegram$/;

export function isWhatsAppGroupId(jid: unknown): jid is string {
  return typeof jid === "string" && WHATSAPP_GROUP_ID.test(jid);
}

export function isFacebookGroupId(jid: unknown): jid is string {
  return typeof jid === "string" && FACEBOOK_GROUP_ID.test(jid);
}

export function isTelegramGroupId(jid: unknown): jid is string {
  return typeof jid === "string" && TELEGRAM_GROUP_ID.test(jid);
}

/** Any group a campaign can target. */
export function isGroupId(jid: unknown): jid is string {
  return isWhatsAppGroupId(jid) || isFacebookGroupId(jid) || isTelegramGroupId(jid);
}

export function channelOf(jid: string): GroupChannel {
  if (jid.endsWith("@facebook")) return "facebook";
  if (jid.endsWith("@telegram")) return "telegram";
  return "whatsapp";
}

/** A Facebook group or Telegram chat: posted to by an account on the bot, not
 *  by a WhatsApp line, so WhatsApp's pacing, caps and leave action do not apply. */
export function isSideChannelGroupId(jid: unknown): jid is string {
  return isFacebookGroupId(jid) || isTelegramGroupId(jid);
}

/** The group's own address on Facebook. */
export function facebookGroupUrl(jid: string): string | null {
  return isFacebookGroupId(jid) ? `https://www.facebook.com/groups/${jid.slice(0, -"@facebook".length)}/` : null;
}

/** A Facebook line is `fb-<name>`; WhatsApp lines never use that prefix. */
export function isFacebookLine(account: string | null | undefined): boolean {
  return typeof account === "string" && account.startsWith("fb-");
}

/** A Telegram line is `tg-<name>`; WhatsApp lines never use that prefix. */
export function isTelegramLine(account: string | null | undefined): boolean {
  return typeof account === "string" && account.startsWith("tg-");
}
