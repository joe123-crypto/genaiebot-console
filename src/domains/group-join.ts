import type { WhatsAppAccount } from "@/src/lib/account-types";

export const INVITE_LINK_ERROR = "Enter a WhatsApp group invite link, such as https://chat.whatsapp.com/…";

/** Parse locally; an invitation is a code, never a URL for our server to fetch. */
export function groupInviteCode(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1024 || /[\u0000-\u0020\u007f\\]/.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.hostname !== "chat.whatsapp.com" || url.port || url.username || url.password || url.hash) return null;
    return /^https:\/\/chat\.whatsapp\.com\/([A-Za-z0-9_-]{16,64})\/?(?:\?[^#]*)?$/i.exec(value.trim())?.[1] ?? null;
  } catch { return null; }
}

export function canJoinOnLine(line: WhatsAppAccount): boolean {
  return Boolean(line) && typeof line.id === "string" && line.configured !== false && !line.deletionPending && line.enabled === true &&
    line.linked === true && line.running === true && line.connected === true;
}

export type GroupJoinState = "submitted" | "already_member" | "unconfirmed";
export type GroupJoinResult = { account: string; requestId: string; state: GroupJoinState; jid: string | null };
export type GroupJoinOutcome = { ok: true; result: GroupJoinResult } | { ok: false; detail: string };

export function groupJoinMessage(state: GroupJoinState): string {
  if (state === "already_member") return "Already a member.";
  if (state === "submitted") return "Join request sent.";
  return "Result unconfirmed.";
}

export function groupJoinDetails(state: GroupJoinState): string {
  if (state === "already_member") return "The group will appear through normal discovery.";
  if (state === "submitted") return "If admin approval is required, the group will appear after approval and discovery.";
  return "The request may have reached WhatsApp. Wait for approval and normal discovery before trying again.";
}
