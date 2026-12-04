import "server-only";
import { redirect } from "next/navigation";
import { requireOperator } from "./auth";
import type { Operator } from "./auth-types";
import { connectedAccounts } from "./account-client";
import { botTarget, finishOnboarding, getWorkspace, hasBot, type Workspace } from "./workspace";
import { can, canManageMembers, memberOf } from "@/src/domains/workspace-access";
import { ONBOARDING_STEPS, onboardingPath, onboardingStep, stepOpen, type OnboardingFacts, type OnboardingStep } from "@/src/domains/onboarding";

/** What the wizard needs to know to place someone. One bot call at most. */
export async function onboardingFacts(workspace: Workspace, uid?: string): Promise<OnboardingFacts> {
  if (!hasBot(workspace)) return { hasBot: false, connectedLines: 0 };
  try {
    const ids = await connectedAccounts(await botTarget());
    const own = workspace.memberOnboarding !== undefined && uid !== undefined;
    return { hasBot: true, connectedLines: ids.filter((id) => !own || workspace.lines?.linkedBy[id]?.uid === uid).length };
  }
  catch { return { hasBot: true, connectedLines: null }; }
}

/**
 * The gate on every wizard page. Onboarding that has ended -- skipped or done
 * -- is never shown again, and a step ahead of what the workspace has goes
 * back to the one that is next.
 */
export async function requireOnboarding(step?: OnboardingStep): Promise<{
  operator: Operator; workspace: Workspace; facts: OnboardingFacts; steps: readonly OnboardingStep[];
}> {
  const operator = await requireOperator();
  const workspace = await getWorkspace();
  if (!workspace) redirect("/login");
  const member = memberOf(workspace, operator.uid);
  const invited = workspace.memberOnboarding !== undefined;
  if (!member || (invited ? workspace.memberOnboarding !== "pending"
    : workspace.onboarding !== "pending" || !canManageMembers(member))) redirect("/");
  const steps = invited ? ONBOARDING_STEPS.filter((each) => each !== "bot" &&
    can(member, each === "whatsapp" ? "lines" : "campaigns")) : ONBOARDING_STEPS;
  // Read-only invitations keep their access levels and have no writes to do.
  if (!steps.length) { await finishOnboarding("done"); redirect("/"); }
  // The bot step needs nothing from the bot, so it makes no call.
  const facts = step === "bot" && !invited ? { hasBot: hasBot(workspace), connectedLines: null }
    : await onboardingFacts(workspace, operator.uid);
  if (invited && !facts.hasBot && !steps.includes("whatsapp")) { await finishOnboarding("done"); redirect("/"); }
  const next = invited ? (facts.connectedLines ? "campaign" : steps[0]) : onboardingStep(facts);
  // The line is this member's last permitted step; do not offer a campaign
  // they cannot create. Completion only changes their personal setup status.
  if (invited && !steps.includes(next)) { await finishOnboarding("done"); redirect("/"); }
  if (!step || (invited && !steps.includes(step))) redirect(onboardingPath(next));
  if ((!invited && !stepOpen(step, facts)) ||
      (invited && step === "campaign" && steps.includes("whatsapp") && facts.connectedLines === 0)) {
    redirect(onboardingPath(next));
  }
  return { operator, workspace, facts, steps };
}
