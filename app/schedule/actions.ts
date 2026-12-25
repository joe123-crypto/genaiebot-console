"use server";

import { requireOperator, auditActor } from "@/src/lib/auth";
import { writeDenial } from "@/src/lib/workspace-guard";

import { revalidatePath } from "next/cache";
import { BOT_TIMEZONE, WRITES_ENABLED } from "@/src/config";
import { BotUnavailableError, WriteRefusedError, getCapabilities, getCampaigns, getCampaignPayload, saveSchedule, saveScheduleEntries } from "@/src/lib/bot-client";
import { canAddScheduleEntry, canEditSchedule, canEditScheduleEntries } from "@/src/lib/write-capabilities";
import { failedWrite, type WriteOutcome } from "@/src/lib/write-outcome";
import type { ScheduleRequest, ScheduleSaveResult, ScheduleEntriesRequest, ScheduleEntriesResult } from "@/src/lib/types";
import { validScheduleEntriesRequest } from "@/src/domains/schedule-entries";
import { isScheduleSaveResult } from "@/src/domains/schedule";
import { randomRunnerCampaignProblem, randomRunnerModeProblem } from "@/src/domains/random-delivery";

export type SaveScheduleOutcome = ({ ok: true } & ScheduleSaveResult) | Extract<WriteOutcome, { ok: false }>;
export type SaveScheduleEntriesOutcome = ({ ok: true } & ScheduleEntriesResult) | { ok: false; detail: string; uncertain?: boolean; receiptChecked?: boolean };

/** A first recurring run, with the ordinary entry writer's revision and receipt
 * semantics. Never turn a campaign on as a side effect of enrolling it. */
export async function addRandomRunnerCampaignAction(input: ScheduleEntriesRequest): Promise<SaveScheduleEntriesOutcome> {
  const operator = await requireOperator();
  if (!WRITES_ENABLED) return { ok: false, detail: "The console is in read-only mode." };
  { const denied = await writeDenial(operator, "schedule"); if (denied) return denied; }
  if (!validScheduleEntriesRequest(input) || input.timezone !== BOT_TIMEZONE || input.changes.length !== 1 ||
      input.changes.some(change => !change.create || change.paused || change.skipped || change.deleted || change.weekdays === undefined || change.time.endsWith(":00"))) {
    return { ok: false, detail: "Choose a campaign, a time in normal mode that is not on the hour, and posting weekdays." };
  }
  let attempted = false;
  try {
    const gate = canAddScheduleEntry(WRITES_ENABLED, await getCapabilities());
    if (!gate.allowed) return { ok: false, detail: gate.reason };
    const change = input.changes[0];
    const { campaign } = await getCampaignPayload(change.slug, input.date, { fresh: true });
    if (!campaign || !campaign.scheduleEdit || !/^[a-f0-9]{64}$/.test(campaign.scheduleEdit.revision)) {
      return { ok: false, detail: "The campaign or its schedule could not be verified. Refresh and try again." };
    }
    if (campaign.scheduleEdit.revision === change.expectedRevision) {
      const problem = randomRunnerModeProblem(campaign.randomDelivery) ?? randomRunnerCampaignProblem(campaign);
      if (problem) return { ok: false, detail: problem };
    }
    // A different revision can mean an earlier attempt committed but its reply
    // was lost. Send the exact original request: the bot checks its receipt
    // first, or refuses a genuinely stale revision without creating a run.
    attempted = true;
    return { ok: true, ...await saveScheduleEntries(input, { by: auditActor(operator) }) };
  } catch (error) {
    const uncertain = attempted && !(error instanceof WriteRefusedError && error.status < 500);
    const failure = failedWrite(error) as Extract<WriteOutcome, { ok: false }>;
    // A preflight read or a transport refusal cannot resolve an earlier lost
    // reply. A writer conflict is definitive: its receipt lookup ran first.
    const receiptChecked = attempted && error instanceof WriteRefusedError && error.status === 409;
    return { ok: false, uncertain, receiptChecked, detail: uncertain ? "The campaign may have been added. Retry the original request to check its receipt." : failure.detail };
  } finally {
    for (const route of ["/", "/schedule", "/campaigns", `/campaigns/${input.changes[0].slug}`]) revalidatePath(route);
  }
}

export async function saveScheduleEntriesAction(input: ScheduleEntriesRequest): Promise<({ ok: true } & ScheduleEntriesResult) | { ok: false; detail: string; uncertain?: boolean }> {
  const operator = await requireOperator();
  if (!WRITES_ENABLED) return { ok: false, detail: "The console is in read-only mode." };
  { const denied = await writeDenial(operator, "schedule"); if (denied) return denied; }
  if (!validScheduleEntriesRequest(input) || input.timezone !== BOT_TIMEZONE) return { ok: false, detail: "Invalid schedule change. Reload and try again." };
  let attempted = false;
  try {
    const capabilities = await getCapabilities();
    const gate = input.changes.some(change => change.weekdays !== undefined)
      ? canAddScheduleEntry(WRITES_ENABLED, capabilities) : canEditScheduleEntries(WRITES_ENABLED, capabilities);
    if (!gate.allowed) return { ok: false, detail: gate.reason };
    attempted = true;
    return { ok: true, ...await saveScheduleEntries(input, { by: auditActor(operator) }) };
  } catch (error) {
    const uncertain = attempted && !(error instanceof WriteRefusedError && error.status < 500);
    const failure = failedWrite(error) as Extract<WriteOutcome, { ok: false }>;
    return { ok: false, uncertain, detail: uncertain ? "Changes may have been saved. Retry the original request to check its receipt; your draft is retained." : failure.detail };
  } finally {
    for (const route of ["/", "/schedule", "/campaigns", ...input.changes.map((change) => `/campaigns/${change.slug}`)]) revalidatePath(route);
  }
}

export async function saveScheduleAction(input: ScheduleRequest): Promise<SaveScheduleOutcome> {
  const operator = await requireOperator();
  if (!WRITES_ENABLED) return { ok: false, detail: "The console is in read-only mode." };
  { const denied = await writeDenial(operator, "schedule"); if (denied) return denied; }
  if (!input || typeof input !== "object" || typeof input.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(input.date) || input.timezone !== BOT_TIMEZONE ||
      !Array.isArray(input.changes) || !input.changes.length || input.changes.length > 100 ||
      new Set(input.changes.map((change) => change?.slug)).size !== input.changes.length ||
      input.changes.some((change) => !change || typeof change.slug !== "string" ||
        !/^[a-z0-9][a-z0-9-]{0,63}$/.test(change.slug) || change.slug === "new" ||
        typeof change.time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(change.time) ||
        typeof change.expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(change.expectedRevision))) {
    return { ok: false, detail: "Invalid schedule change. Reload the latest times and try again." };
  }
  let attempted = false;
  try {
    const gate = canEditSchedule(WRITES_ENABLED, await getCapabilities());
    if (!gate.allowed) return { ok: false, detail: gate.reason };
    attempted = true;
    const result = await saveSchedule(input, { by: auditActor(operator) });
    return { ok: true, ...result };
  } catch (error) {
    // A lost reply can follow a committed change. Confirm it from live config
    // before letting the operator retry the same draft.
    const uncertain = attempted && error instanceof BotUnavailableError &&
      (!(error instanceof WriteRefusedError) || error.status >= 500);
    if (uncertain) {
      try {
        const current = await getCampaigns(input.date, { fresh: true });
        const campaigns = input.changes.map((change) => {
          const row = current.find((campaign) => campaign.slug === change.slug);
          const minutes = row?.scheduleMinutes !== undefined ? row.scheduleMinutes
            : row?.hour === null || row?.hour === undefined ? null : row.hour * 60 + (row.minute ?? 0);
          const [hour, minute] = change.time.split(":").map(Number);
          return row?.scheduleEdit && minutes === hour * 60 + minute ? { slug: row.slug, minutes, scheduleEdit: row.scheduleEdit } : null;
        });
        const result = { campaigns };
        if (isScheduleSaveResult(result, input)) return { ok: true, ...result };
      } catch { /* Keep the original unknown-outcome message and the draft. */ }
    }
    const failure = failedWrite(error) as Extract<WriteOutcome, { ok: false }>;
    return uncertain && failure.code !== "config_rate_limited"
      ? { ...failure, detail: `${failure.detail} Changes may have been saved; your draft is still here. Retry to check the latest times.` }
      : failure;
  } finally {
    for (const path of ["/schedule", "/", "/campaigns", ...input.changes.map(({ slug }) => `/campaigns/${slug}`)]) revalidatePath(path);
  }
}
