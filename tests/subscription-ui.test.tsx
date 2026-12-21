// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SubscriptionDetails } from "@/app/subscription/subscription-details";
import { DAY_MS, grantSubscription, pendingSubscription, startTrial } from "@/src/domains/subscription.mjs";

afterEach(cleanup);
const NOW = Date.now();
const ID = "workspace-one";
describe("manual subscription screen", () => {
  it("shows admin access without a trial or paid deadline", () => {
    render(<SubscriptionDetails workspace={{ id: ID, subscription: startTrial(undefined, NOW - 8 * DAY_MS), subscriptionExempt: true }} zone="UTC" />);
    expect(screen.getByRole("heading", { name: "Administrator access" })).toBeTruthy();
    expect(screen.getByText(/no trial or paid-through deadline/)).toBeTruthy();
    expect(screen.queryByText(/Trial ended/)).toBeNull();
  });
  it("shows trial dates in the user's timezone and prepares all three contact links", () => {
    render(<SubscriptionDetails workspace={{ id: ID, subscription: startTrial(undefined, NOW) }} zone="Africa/Algiers" />);
    expect(screen.getByRole("heading", { name: "Your seven-day free trial" })).toBeTruthy();
    expect(screen.getByText(/Africa\/Algiers/)).toBeTruthy();
    for (const name of ["Email the developer", "WhatsApp (Algeria)", "WhatsApp (Zimbabwe)"]) {
      const contact = screen.getByRole("link", { name: new RegExp(name.replace(/[()]/g, "\\$&")) });
      expect(decodeURIComponent(contact.getAttribute("href")!)).toContain(ID);
    }
  });
  it("shows confirmed suspension accurately and leaves account deletion accessible", () => {
    render(<SubscriptionDetails workspace={{ id: ID, subscription: startTrial(undefined, NOW - 8 * DAY_MS), subscriptionRuntime: { state: "suspended" } }} zone="Africa/Harare" />);
    expect(screen.getByRole("heading", { name: "Subscription required" })).toBeTruthy();
    expect(screen.getByText(/Bot activity is paused/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Account settings and account deletion" }).getAttribute("href")).toBe("/account");
    expect(screen.queryByRole("link", { name: "Return to console" })).toBeNull();
  });
  it("does not claim that an unconfirmed shutdown has already finished", () => {
    render(<SubscriptionDetails workspace={{ id: ID, subscription: startTrial(undefined, NOW - 8 * DAY_MS) }} zone="UTC" />);
    expect(screen.getByText(/suspension is pending confirmation/)).toBeTruthy();
  });
  it("distinguishes successful payment from a pending restart", () => {
    render(<SubscriptionDetails workspace={{ id: ID, subscription: grantSubscription(startTrial(undefined, NOW - 8 * DAY_MS), 30, NOW), subscriptionRuntime: { state: "error" } }} zone="UTC" />);
    expect(screen.getByRole("heading", { name: "Your subscription is active" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("restart is pending verification");
  });
  it("explains that the trial begins when the bot is ready", () => {
    render(<SubscriptionDetails workspace={{ id: ID, subscription: pendingSubscription() }} zone="UTC" />);
    expect(screen.getByText(/trial begins when your bot is ready/)).toBeTruthy();
  });
});
