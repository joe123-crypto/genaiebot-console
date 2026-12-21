import { describe, expect, it } from "vitest";
import { DAY_MS, TRIAL_MS, grantSubscription, parseSubscription, pendingSubscription, startTrial, subscriptionContacts, subscriptionState } from "@/src/domains/subscription.mjs";
import { abandonment, shouldNoteActivity } from "@/src/domains/abandoned-bot";

const NOW = Date.parse("2026-12-21T13:00:00.000Z");

describe("workspace subscription entitlement", () => {
  it("keeps a new workspace pending until its bot is ready", () => {
    expect(subscriptionState(pendingSubscription(), NOW).status).toBe("pending");
    const trial = startTrial(pendingSubscription(), NOW);
    expect(trial.trialEndsAt).toBe(new Date(NOW + TRIAL_MS).toISOString());
    expect(subscriptionState(trial, NOW + TRIAL_MS - 1).status).toBe("trial");
    expect(subscriptionState(trial, NOW + TRIAL_MS)).toMatchObject({ status: "expired", allowed: false });
  });

  it("never resets the trial after sign-in or bot recreation", () => {
    const trial = startTrial(undefined, NOW);
    expect(startTrial(trial, NOW + 100 * DAY_MS)).toEqual(trial);
    expect(subscriptionState(startTrial(trial, NOW + 100 * DAY_MS), NOW + 100 * DAY_MS).allowed).toBe(false);
  });

  it("adds paid days after remaining trial or paid access, and clears revocation", () => {
    const trial = startTrial(undefined, NOW);
    const paid = grantSubscription(trial, 30, NOW);
    expect(paid.paidUntil).toBe(new Date(NOW + 37 * DAY_MS).toISOString());
    const extended = grantSubscription({ ...paid, revokedAt: new Date(NOW).toISOString() }, 30, NOW);
    expect(extended.paidUntil).toBe(new Date(NOW + 67 * DAY_MS).toISOString());
    expect(extended.revokedAt).toBeNull();
    expect(subscriptionState(paid, NOW + 37 * DAY_MS)).toMatchObject({ status: "expired", allowed: false });
  });

  it("starts an expired renewal from now", () => {
    expect(grantSubscription(startTrial(undefined, NOW - 90 * DAY_MS), 30, NOW).paidUntil)
      .toBe(new Date(NOW + 30 * DAY_MS).toISOString());
  });

  it("revocation overrides both trial and paid access", () => {
    const record = { ...grantSubscription(startTrial(undefined, NOW), 30, NOW), revokedAt: new Date(NOW).toISOString() };
    expect(subscriptionState(record, NOW)).toMatchObject({ status: "revoked", allowed: false });
  });

  it.each([null, {}, { version: 2 }, { ...pendingSubscription(), trialEndsAt: "bad" },
    { ...pendingSubscription(), trialStartedAt: new Date(NOW).toISOString() },
    { ...startTrial(undefined, NOW), trialEndsAt: new Date(NOW + DAY_MS).toISOString() }])("fails closed for a malformed record", (value) => {
    expect(parseSubscription(value)).toBeNull();
    expect(subscriptionState(value, NOW).allowed).toBe(false);
    expect(() => startTrial(value, NOW)).toThrow();
  });

  it("keeps legacy records unmanaged until the explicit migration", () => {
    expect(subscriptionState(undefined, NOW).status).toBe("unmanaged");
  });

  it.each([0, -1, 1.5, NaN, 3651])("refuses invalid paid durations (%s)", days => {
    expect(() => grantSubscription(startTrial(undefined, NOW), days, NOW)).toThrow();
  });

  it("preserves subscription-managed workspaces instead of destructive abandonment cleanup", () => {
    const data = { subscription: startTrial(undefined, NOW - 20 * DAY_MS) };
    expect(abandonment(data, NOW)).toBeNull();
    expect(shouldNoteActivity(data, NOW)).toBe(false);
  });

  it("prepares the exact email and both WhatsApp links with the workspace ID", () => {
    const contacts = subscriptionContacts("workspace+one&two");
    expect(contacts).toHaveLength(3);
    expect(contacts[0].href).toMatch(/^mailto:munemojoseph332@gmail.com\?/);
    expect(new URL(contacts[0].href).searchParams.get("body")).toContain("workspace+one&two");
    expect(new URL(contacts[1].href).pathname).toBe("/213563719936");
    expect(new URL(contacts[2].href).pathname).toBe("/263785632943");
    expect(new URL(contacts[2].href).searchParams.get("text")).toContain("workspace+one&two");
  });
});
