"use server";

import { requireOperator, auditActor } from "@/src/lib/auth";
import { writeDenial } from "@/src/lib/workspace-guard";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import {
  THEME_COOKIE_MAX_AGE_SECONDS, THEME_COOKIE_NAME,
  TIMEZONE_COOKIE_MAX_AGE_SECONDS, TIMEZONE_COOKIE_NAME, WRITES_ENABLED,
} from "@/src/config";
import { isDisplayTimezone } from "@/src/lib/timezone";
import { isTheme } from "@/src/lib/theme";
import { getConfiguration, updateSettings, writeConfig } from "@/src/lib/bot-client";
import {
  capChange, capDraftProblems, storedSettings, type CapChange, type CapDraft,
} from "@/src/domains/cap-settings";
import { canRandomDelivery, canBalanceDelivery } from "@/src/lib/write-capabilities";
import { READ_ONLY_OUTCOME, failedWrite, type WriteOutcome } from "@/src/lib/write-outcome";

/**
 * Save the cap settings.
 *
 * `expected` is the settings as the form loaded them, in the bot's field names.
 * Only the fields this save changes are compared, so someone else's edit to an
 * unrelated setting does not block it, and a newer value in one it does change
 * is never written over unseen. Guarded here as well as in the UI: a server
 * action is a reachable POST, protected by both a session and write gates.
 */
export async function saveCapSettingsAction(draft: CapDraft, expected: Required<CapChange>): Promise<WriteOutcome> {
  const operator = await requireOperator();
  if (!WRITES_ENABLED) return READ_ONLY_OUTCOME;
  { const denied = await writeDenial(operator, "settings"); if (denied) return denied; }
  if (!draft || typeof draft !== "object" || typeof draft.enabled !== "boolean" ||
      typeof draft.rotation !== "boolean" ||
      typeof draft.defaultActivity !== "string" || !draft.bands || typeof draft.bands !== "object" ||
      Object.values(draft.bands).some((pair) => !Array.isArray(pair) || pair.length !== 2 ||
        pair.some((value) => typeof value !== "string")) ||
      !expected || typeof expected !== "object" || typeof expected.caps_enabled !== "boolean" ||
      typeof expected.rotation_enabled !== "boolean" ||
      typeof expected.activity !== "string" || !expected.bands || typeof expected.bands !== "object" ||
      JSON.stringify(Object.keys(expected.bands).sort()) !== JSON.stringify(Object.keys(draft.bands).sort())) {
    return { ok: false, detail: "The change could not be read." };
  }

  try {
    const overview = await getConfiguration({ fresh: true });
    const settings = overview.capSettings;
    if (!settings) {
      return { ok: false, detail: "This bot predates editing cap settings from the console." };
    }
    const problems = capDraftProblems(draft, settings);
    if (problems.length > 0) return { ok: false, detail: "The settings were not saved.", problems };

    // What the operator changed is measured against what the form loaded, not
    // against the bot's settings now: a field they never touched must not look
    // edited just because someone else has since changed it.
    const loaded = {
      enabled: expected.caps_enabled,
      rotation: expected.rotation_enabled,
      defaultActivity: expected.activity,
      bands: expected.bands,
    };
    const change = capChange(draft, loaded);
    const fields = Object.keys(change) as (keyof CapChange)[];
    if (fields.length === 0) return { ok: true };
    const current = storedSettings(settings);
    if (fields.some((field) => JSON.stringify(expected[field]) !== JSON.stringify(current[field]))) {
      return { ok: false, detail: "The settings changed since this page loaded. Reload it to see the latest." };
    }
    await updateSettings(change, { by: auditActor(operator) });
  } catch (error) {
    return failedWrite(error);
  }
  // Caps decide what every campaign sends today, so every screen re-reads.
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Pick the clock the console is read on.
 *
 * Alone among the actions here it does not gate on `WRITES_ENABLED`: nothing
 * reaches the bot and nothing about a send changes. It sets a cookie on the
 * browser that asked, so a read-only console can still be read in Algiers time
 * and two operators can watch the same bot on different clocks.
 */
export async function setDisplayTimezoneAction(zone: string): Promise<WriteOutcome> {
  await requireOperator();
  if (!isDisplayTimezone(zone)) return { ok: false, detail: "That is not one of the zones the console shows." };
  (await cookies()).set(TIMEZONE_COOKIE_NAME, zone, {
    maxAge: TIMEZONE_COOKIE_MAX_AGE_SECONDS,
    sameSite: "lax",
    path: "/",
  });
  // Times are server-rendered on every screen, so every screen re-reads.
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Pick whether the console is read light or dark.
 *
 * Like the clock, it does not gate on `WRITES_ENABLED`: nothing reaches the
 * bot. It sets a cookie on the browser that asked, which the root layout reads
 * so the next page paints in the chosen theme from its first frame.
 */
export async function setThemeAction(theme: string): Promise<WriteOutcome> {
  await requireOperator();
  if (!isTheme(theme)) return { ok: false, detail: "That is not one of the themes the console offers." };
  (await cookies()).set(THEME_COOKIE_NAME, theme, {
    maxAge: THEME_COOKIE_MAX_AGE_SECONDS,
    sameSite: "lax",
    path: "/",
  });
  // The theme is set on the root element, so the whole tree re-renders with it.
  revalidatePath("/", "layout");
  return { ok: true };
}

/** The bot transaction owns the revision check; a fresh browser read is not a CAS. */
export async function saveRandomDeliveryAction(enabled: boolean, expectedRevision: string, setting: "mode" | "balance" = "mode"): Promise<WriteOutcome> {
  const operator = await requireOperator();
  if (!WRITES_ENABLED) return READ_ONLY_OUTCOME;
  const denied = await writeDenial(operator, "settings");
  if (denied) return denied;
  if ((setting !== "mode" && setting !== "balance") || typeof enabled !== "boolean" || typeof expectedRevision !== "string" ||
      !/^(?:initial|[a-f0-9]{32})$/.test(expectedRevision)) {
    return { ok: false, detail: "The delivery setting could not be read. Refresh before saving." };
  }
  try {
    const configuration = await getConfiguration({ fresh: true });
    const balancing = setting === "balance";
    const gate = (balancing ? canBalanceDelivery : canRandomDelivery)(WRITES_ENABLED, configuration.writes);
    if (!gate.allowed) return { ok: false, detail: gate.reason };
    const delivery = configuration.randomDelivery;
    if (balancing && (!delivery?.enabled || delivery.effectiveMode !== "random" || delivery.status !== "ready")) {
      return { ok: false, detail: "Wait for Random delivery to be active before changing workload balancing." };
    }
    if ((balancing ? delivery?.balance?.revision : delivery?.revision) !== expectedRevision) {
      return { ok: false, detail: "Delivery settings changed. Refresh before saving." };
    }
    const field = balancing ? "random_delivery_balance_enabled" : "random_delivery_enabled";
    await writeConfig("settings", "defaults", { fields: { [field]: enabled }, expectedRevision }, { by: auditActor(operator) });
  } catch (error) {
    return failedWrite(error);
  }
  revalidatePath("/", "layout");
  return { ok: true };
}
