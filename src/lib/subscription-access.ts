import "server-only";
import { workspaceSubscriptionState, SUBSCRIPTION_REQUIRED } from "@/src/domains/subscription.mjs";
import { BotUnavailableError } from "./bot-errors";

export class SubscriptionRequiredError extends BotUnavailableError {
  constructor() { super(SUBSCRIPTION_REQUIRED, 402); this.name = "SubscriptionRequiredError"; }
}

/** Call only with a workspace read freshly for this request. */
export function requireSubscription(workspace: { subscription?: unknown; subscriptionExempt?: boolean }): void {
  if (!workspaceSubscriptionState(workspace).allowed) throw new SubscriptionRequiredError();
}
