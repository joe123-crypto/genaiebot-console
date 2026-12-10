// @ts-check
// A Facebook browser session as the bot stores it: a Playwright storageState
// holding only Facebook's own cookies. Import-free, so both the fbg command
// (push.mjs) and the console's Connect dialog use the same rules.

/** The same rule as the bot's line names: fb-<name>, at most 40 characters after the prefix. */
export const LINE_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * @param {{ cookies?: Array<{ name: string, value: string, domain: string }> }} state
 * @returns {string} the Facebook user id the session is signed in as
 */
export function sessionUser(state) {
  const cookie = state?.cookies?.find((c) => c.name === "c_user" && /(^|\.)facebook\.com$/.test(c.domain.replace(/^\./, "")));
  if (!cookie?.value) throw new Error("This profile is not signed in to Facebook. Run `connect` for it first.");
  return cookie.value;
}

/**
 * Keeps only Facebook's own cookies and storage: the profile may hold other
 * sites' sign-ins, and none of them belong on the bot.
 *
 * @param {{ cookies?: any[], origins?: any[] }} state
 */
export function facebookOnly(state) {
  const ours = (/** @type {string} */ host) => /(^|\.)(facebook\.com|fbcdn\.net)$/.test(host.replace(/^\./, ""));
  return {
    cookies: (state.cookies ?? []).filter((c) => ours(c.domain)),
    origins: (state.origins ?? []).filter((o) => {
      try {
        return ours(new URL(o.origin).hostname);
      } catch {
        return false;
      }
    }),
  };
}
