/** Shared by the server and the privileged administration CLI. No credentials. */
export const DAY_MS = 86_400_000;
export const TRIAL_MS = 7 * DAY_MS;
export const SUBSCRIPTION_REQUIRED = "Your workspace subscription has expired. Contact the developer to continue.";

/** @typedef {{version: 1, trialStartedAt: string|null, trialEndsAt: string|null, paidUntil: string|null, revokedAt: string|null}} Subscription */

/** @returns {Subscription} */
export function pendingSubscription() {
  return { version: 1, trialStartedAt: null, trialEndsAt: null, paidUntil: null, revokedAt: null };
}

/** @param {unknown} value */
export function timestamp(value) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))
    ? Date.parse(value) : null;
}

/** Undefined means legacy/unmanaged; null means a corrupt record (deny access).
 * @param {unknown} value
 * @returns {Subscription | undefined | null}
 */
export function parseSubscription(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const s = /** @type {Record<string, unknown>} */ (value);
  if (s.version !== 1) return null;
  for (const key of ["trialStartedAt", "trialEndsAt", "paidUntil", "revokedAt"]) {
    if (s[key] !== null && timestamp(s[key]) === null) return null;
  }
  if ((s.trialStartedAt === null) !== (s.trialEndsAt === null)) return null;
  if (s.trialStartedAt !== null && timestamp(s.trialEndsAt) - timestamp(s.trialStartedAt) !== TRIAL_MS) return null;
  return /** @type {Subscription} */ (value);
}

/** @param {unknown} value @param {number} [now] */
export function subscriptionState(value, now = Date.now()) {
  const record = parseSubscription(value);
  /** @type {"unmanaged"|"invalid"|"pending"|"trial"|"active"|"expired"|"revoked"} */
  let status = "unmanaged";
  if (record === null) status = "invalid";
  else if (record) {
    if (record.revokedAt) status = "revoked";
    else if (record.paidUntil && timestamp(record.paidUntil) > now) status = "active";
    else if (record.trialEndsAt && timestamp(record.trialEndsAt) > now) status = "trial";
    else if (!record.trialStartedAt && !record.paidUntil) status = "pending";
    else status = "expired";
  }
  const endsAt = record?.paidUntil && timestamp(record.paidUntil) >= (timestamp(record.trialEndsAt) ?? 0)
    ? record.paidUntil : record?.trialEndsAt ?? null;
  return { status, record, allowed: !["invalid", "expired", "revoked"].includes(status), endsAt };
}

/** The exemption flag is derived on the server, never read from a stored profile.
 * @param {{subscription?: unknown, subscriptionExempt?: boolean}} workspace
 * @param {number} [now]
 */
export function workspaceSubscriptionState(workspace, now = Date.now()) {
  const view = subscriptionState(workspace.subscription, now);
  if (workspace.subscriptionExempt === true) return { ...view, status: /** @type {const} */ ("exempt"), allowed: true, endsAt: null };
  return view;
}

/** Start once, including after bot recreation; malformed records never reset.
 * @param {unknown} value @param {number} [now] @returns {Subscription}
 */
export function startTrial(value, now = Date.now()) {
  const record = parseSubscription(value);
  if (record === null) throw new Error("Invalid subscription record; repair it before continuing.");
  const current = record ?? pendingSubscription();
  if (current.trialStartedAt) return current;
  return { ...current, trialStartedAt: new Date(now).toISOString(), trialEndsAt: new Date(now + TRIAL_MS).toISOString() };
}

/** @param {unknown} value @param {number} days @param {number} [now] @returns {Subscription} */
export function grantSubscription(value, days, now = Date.now()) {
  if (!Number.isSafeInteger(days) || days < 1 || days > 3650) throw new Error("--days must be an integer between 1 and 3650");
  const current = parseSubscription(value);
  if (!current) throw new Error("Enroll this workspace before granting a subscription.");
  const until = Math.max(now, timestamp(current.trialEndsAt) ?? 0, timestamp(current.paidUntil) ?? 0) + days * DAY_MS;
  return { ...current, paidUntil: new Date(until).toISOString(), revokedAt: null };
}

/** A subscription-managed workspace's setup is retained, even after expiry.
 * @param {Record<string, unknown>} data
 */
export function subscriptionManaged(data) { return data.subscription !== undefined; }

/** @param {string} workspaceId */
export function subscriptionContacts(workspaceId) {
  const message = `Hello, I would like to arrange a subscription for my Genaie workspace ${workspaceId}.`;
  return [
    { label: "Email the developer", detail: "munemojoseph332@gmail.com", href: `mailto:munemojoseph332@gmail.com?subject=${encodeURIComponent(`Genaie subscription — ${workspaceId}`)}&body=${encodeURIComponent(message)}` },
    { label: "WhatsApp (Algeria)", detail: "+213563719936", href: `https://wa.me/213563719936?text=${encodeURIComponent(message)}` },
    { label: "WhatsApp (Zimbabwe)", detail: "+263785632943", href: `https://wa.me/263785632943?text=${encodeURIComponent(message)}` },
  ];
}
