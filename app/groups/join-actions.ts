"use server";

import { requireOperator, auditActor } from "@/src/lib/auth";
import { writeDenial } from "@/src/lib/workspace-guard";
import { WRITES_ENABLED } from "@/src/config";
import { BotUnavailableError, WriteRefusedError, getOverview, joinWhatsAppGroup } from "@/src/lib/bot-client";
import { AccountApiError, getAccounts } from "@/src/lib/account-client";
import { ACCOUNT_ID } from "@/src/lib/account-types";
import { canAct } from "@/src/lib/write-capabilities";
import { failedWrite } from "@/src/lib/write-outcome";
import { canJoinOnLine, groupInviteCode, INVITE_LINK_ERROR, type GroupJoinOutcome } from "@/src/domains/group-join";

export async function joinGroupAction(account: string, inviteLink: string, requestId: string): Promise<GroupJoinOutcome> {
  const operator = await requireOperator();
  if (!WRITES_ENABLED) return { ok: false, detail: "The console is in read-only mode." };
  const denied = await writeDenial(operator, "groups");
  if (denied) return denied;
  if (typeof account !== "string" || !ACCOUNT_ID.test(account)) return { ok: false, detail: "Select a WhatsApp line." };
  const code = groupInviteCode(inviteLink);
  if (!code) return { ok: false, detail: INVITE_LINK_ERROR };
  if (typeof requestId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(requestId)) {
    return { ok: false, detail: "Reopen Join group and try again." };
  }
  let dispatched = false;
  try {
    const [overview, accounts] = await Promise.all([getOverview(undefined, { fresh: true }), getAccounts()]);
    const gate = canAct(WRITES_ENABLED, overview.actions, "joinGroup");
    if (!gate.allowed) return { ok: false, detail: gate.reason };
    const line = accounts.accounts.find(line => line.id === account);
    if (!line || !canJoinOnLine(line)) return { ok: false, detail: "This line is no longer active and connected. Refresh its status or choose another line." };
    dispatched = true;
    return { ok: true, result: await joinWhatsAppGroup(account, `https://chat.whatsapp.com/${code}`, requestId, auditActor(operator)) };
  } catch (error) {
    if (error instanceof AccountApiError) return { ok: false, detail: error.message };
    if (dispatched && error instanceof BotUnavailableError && !(error instanceof WriteRefusedError)) {
      return { ok: true, result: { account, requestId, state: "unconfirmed", jid: null } };
    }
    const outcome = failedWrite(error);
    return outcome.ok ? { ok: false, detail: "The join result could not be confirmed." } : outcome;
  }
}
