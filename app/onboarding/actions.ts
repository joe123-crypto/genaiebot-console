"use server";

import { redirect } from "next/navigation";
import { requireOperator } from "@/src/lib/auth";
import { botTarget, finishOnboarding, getWorkspace } from "@/src/lib/workspace";
import { writeDenial } from "@/src/lib/workspace-guard";
import { recordChannelLinked } from "@/src/lib/line-registry";
import { checkFacebookLines, facebookRequest } from "@/src/lib/facebook-client";
import { checkTelegramLines, telegramRequest } from "@/src/lib/telegram-client";
import { FACEBOOK_LINE_ID } from "@/src/lib/facebook-types";
import { TELEGRAM_LINE_ID } from "@/src/lib/telegram-types";
import { createHash } from "node:crypto";
import { createCampaignAction } from "@/app/campaigns/new/actions";
import type { CreateCampaignOutcome, NewCampaign } from "@/src/domains/campaign-create";

/** Verify a channel sign-in before letting it satisfy this person's setup. */
export async function confirmOnboardingChannelAction(channel: "facebook" | "telegram", line: string) {
  const operator = await requireOperator();
  const denied = await writeDenial(operator, "lines");
  if (denied) return denied;
  if (channel !== "facebook" && channel !== "telegram" || typeof line !== "string" ||
      !(channel === "facebook" ? FACEBOOK_LINE_ID : TELEGRAM_LINE_ID).test(line)) {
    return { ok: false, detail: "Choose a valid channel account." } as const;
  }
  try {
    const workspace = await getWorkspace();
    if (!workspace) return { ok: false, detail: "Sign in to continue." } as const;
    const linkedBy = workspace.lines?.linkedBy[line]?.uid;
    const invitedName = `default-${createHash("sha256").update(operator.uid).digest("hex").slice(0, 12)}`;
    const name = line.slice(3);
    if (workspace.memberOnboarding !== undefined &&
        (linkedBy && linkedBy !== operator.uid || name !== invitedName &&
          !new RegExp(`^${invitedName}-(?:[2-9]|[1-9][0-9]+)$`).test(name))) {
      return { ok: false, detail: "Connect your own channel account to continue." } as const;
    }
    const target = await botTarget();
    const lines = channel === "facebook"
      ? checkFacebookLines(await facebookRequest({ op: "lines" }, target))
      : checkTelegramLines(await telegramRequest({ op: "lines" }, target));
    if (!lines.some((account) => account.line === line && account.hasSession && account.signedIn)) {
      return { ok: false, detail: "The account is not connected yet. Check sign-in and try again." } as const;
    }
    await recordChannelLinked(operator, workspace, line);
    return { ok: true } as const;
  } catch {
    return { ok: false, detail: "Your connection could not be confirmed. Try again shortly." } as const;
  }
}

/**
 * Leave the wizard for good. Nothing is made on the way out: whatever the user
 * had done stays, and the rest they set up from each page in its usual place.
 */
export async function skipOnboardingAction(): Promise<void> {
  await requireOperator();
  await finishOnboarding("skipped");
  redirect("/");
}

/**
 * The wizard's last step: the campaign, and the end of onboarding with it, in
 * one request. Ending it in a second request left a gap where anything that
 * read the workspace -- the page re-rendered by the campaign's revalidation,
 * the dashboard being opened -- still saw onboarding open, and sent the user
 * back to the campaign details. A failure to record it fails the request, so
 * the step's retry, which replays the same campaign, records it again.
 */
export async function createOnboardingCampaignAction(input: NewCampaign): Promise<CreateCampaignOutcome> {
  const result = await createCampaignAction(input);
  if (result.ok) await finishOnboarding("done");
  return result;
}
