// @ts-check
// A small client for the parts of Unipile's v2 API that post to Facebook
// groups from a connected personal account.
//
// Meta removed group publishing from the Graph API in v19 (2024), so there is
// no official route. Unipile connects the user's own Facebook account through
// a hosted sign-in page (which deals with 2FA and checkpoints) and acts as that
// account. It is not a Meta partner: posting this way is against Meta's terms
// and Facebook limits accounts that post the same thing into many groups.
// Callers should post slowly, to few groups, and never retry a failed login.
//
// Plain JavaScript with JSDoc types so that both the scripts (run by plain
// node) and the Next.js console (allowJs) can import it. No dependencies.
//
// Reference: https://developer.unipile.com/v2.0/docs/facebook-groups

export const DEFAULT_BASE_URL = "https://api.unipile.com/v2";

/** Account statuses after which the user must sign in again. */
export const RECONNECT_STATUSES = new Set(["disconnected", "partial"]);
/** Account statuses where Unipile reports a fault on its side or the provider's. */
export const UNHEALTHY_STATUSES = new Set(["errored", "degraded"]);

/**
 * @typedef {{ id: string, name: string, status: string, isLocked: boolean }} UnipileAccount
 * @typedef {{
 *   id: string, name: string, membershipStatus: string,
 *   membersCount: number | null, isAdmin: boolean, profileUrl: string | null,
 * }} FacebookGroup
 * @typedef {{ bytes: Uint8Array, contentType: string, filename: string }} PostImage
 * @typedef {{ status: "published", id: string, shareUrl: string | null }} PublishedPost
 * @typedef {{ status: "draft", draftId: string, draftStatus: string }} PendingPost
 * @typedef {PublishedPost | PendingPost} PostResult
 */

/** An error answer from Unipile, from its RFC 7807 body. */
export class UnipileError extends Error {
  /**
   * @param {{ status: number, type?: string, title?: string, detail?: string, reqId?: string, retryAfter?: number | null }} init
   */
  constructor(init) {
    const label = init.type ? `${init.type} (${init.status})` : `HTTP ${init.status}`;
    super([label, init.title, init.detail].filter(Boolean).join(": "));
    this.name = "UnipileError";
    this.status = init.status;
    this.type = init.type ?? "";
    this.title = init.title ?? "";
    this.detail = init.detail ?? "";
    this.reqId = init.reqId ?? "";
    /** Seconds Unipile asks us to wait, from `retry-after`, when it sent one. */
    this.retryAfter = init.retryAfter ?? null;
  }
}

/** True when the account has to sign in again before it can do anything. */
export function needsReconnect(/** @type {unknown} */ err) {
  return (
    err instanceof UnipileError &&
    (err.type === "provider/invalid_authorization" || err.type === "provider/unknown_authentication_context")
  );
}

/** True for both Unipile's own limiter and Facebook's. */
export function isRateLimited(/** @type {unknown} */ err) {
  return err instanceof UnipileError && err.status === 429;
}

/**
 * @param {{ apiKey: string, baseUrl?: string, fetch?: typeof fetch }} options
 */
export function createUnipileClient({ apiKey, baseUrl = DEFAULT_BASE_URL, fetch: fetchImpl = fetch }) {
  if (!apiKey) throw new Error("A Unipile API key is required.");
  const root = baseUrl.replace(/\/+$/, "");

  /**
   * @param {string} method
   * @param {string} path
   * @param {{ query?: Record<string, string | number | undefined>, body?: unknown }} [options]
   * @returns {Promise<{ status: number, data: any }>}
   */
  async function request(method, path, { query, body } = {}) {
    const url = new URL(root + path);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
    }
    /** @type {Record<string, string>} */
    const headers = { "X-API-KEY": apiKey, accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetchImpl(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { detail: text.slice(0, 500) };
      }
    }
    if (!response.ok) {
      const retry = Number(response.headers.get("retry-after"));
      throw new UnipileError({
        status: response.status,
        type: data?.type,
        title: data?.title,
        detail: data?.detail,
        reqId: data?.req_id,
        retryAfter: Number.isFinite(retry) && retry > 0 ? retry : null,
      });
    }
    return { status: response.status, data };
  }

  const account = (/** @type {string} */ id) => `/${encodeURIComponent(id)}`;

  return {
    /**
     * A hosted sign-in page for a new Facebook account, or, given
     * `accountId`, for signing an existing one in again (same account id).
     * After sign-in the browser goes to `redirectUri` with `account_id`,
     * `provider` and `state` in the query, or `error_title` on failure.
     *
     * @param {{ redirectUri: string, expiresOn: Date, state?: string, accountId?: string }} options
     * @returns {Promise<string>}
     */
    async createConnectLink({ redirectUri, expiresOn, state, accountId }) {
      const common = { expires_on: expiresOn.toISOString(), redirect_uri: redirectUri, ...(state ? { state } : {}) };
      const body = accountId
        ? { account_id: accountId, ...common }
        : { providers: "facebook", ...common, config: { facebook: { surface: "facebook" } } };
      const { data } = await request("POST", "/auth/link", { body });
      if (!data?.link) throw new Error("Unipile returned no sign-in link.");
      return data.link;
    },

    /** Every connected Facebook account. @returns {Promise<UnipileAccount[]>} */
    async listAccounts() {
      /** @type {UnipileAccount[]} */
      const accounts = [];
      const limit = 100;
      for (let offset = 0; ; offset += limit) {
        const { data } = await request("GET", "/accounts/", { query: { provider: "facebook", limit, offset } });
        const page = Array.isArray(data?.data) ? data.data : [];
        for (const item of page) {
          accounts.push({ id: item.id, name: item.name ?? "", status: item.status ?? "", isLocked: Boolean(item.is_locked) });
        }
        if (!data?.has_more || page.length === 0) return accounts;
      }
    },

    /**
     * Groups the account is a member of whose name matches `keywords`.
     * Unipile has no "all my groups" call: keywords are required.
     *
     * @param {string} accountId
     * @param {{ keywords: string, limit?: number, cursor?: string }} options
     * @returns {Promise<{ groups: FacebookGroup[], nextCursor: string | null }>}
     */
    async searchGroups(accountId, { keywords, limit, cursor }) {
      if (!keywords?.trim()) throw new Error("Unipile needs keywords to search groups.");
      const { data } = await request("POST", `${account(accountId)}/search/groups`, {
        query: { limit, cursor },
        body: { keywords, is_member: true },
      });
      const items = Array.isArray(data?.data) ? data.data : [];
      return {
        groups: items.map((/** @type {any} */ item) => ({
          id: String(item.id),
          name: item.name ?? "",
          membershipStatus: item.membership_status ?? "",
          membersCount: typeof item.members_count === "number" ? item.members_count : null,
          isAdmin: Boolean(item.is_admin),
          profileUrl: item.profile_url ?? null,
        })),
        nextCursor: data?.next_cursor || null,
      };
    },

    /**
     * Posts into a group as the account. 201 means it is live; 202 means
     * Facebook has not confirmed it yet, and the draft must be resolved, never
     * posted again.
     *
     * @param {string} accountId
     * @param {string} groupId
     * @param {{ text: string, images?: PostImage[] }} post
     * @returns {Promise<PostResult>}
     */
    async postToGroup(accountId, groupId, { text, images = [] }) {
      if (!text?.trim()) throw new Error("A group post needs text.");
      /** @type {Record<string, unknown>} */
      const body = { text };
      if (images.length) {
        body.attachments = images.map((image) => ({
          content: Buffer.from(image.bytes).toString("base64"),
          content_type: image.contentType,
          filename: image.filename,
        }));
      }
      const { status, data } = await request("POST", `${account(accountId)}/groups/${encodeURIComponent(groupId)}/posts`, { body });
      return readPostResult(status, data);
    },

    /**
     * Checks once whether a pending post went live. Unipile documents this
     * for LinkedIn; for Facebook it is unconfirmed.
     *
     * @param {string} accountId
     * @param {string} draftId
     * @returns {Promise<PostResult>}
     */
    async resolvePostDraft(accountId, draftId) {
      const { status, data } = await request("GET", `${account(accountId)}/posts/drafts/${encodeURIComponent(draftId)}`);
      return readPostResult(status, data);
    },
  };
}

/**
 * @param {number} status
 * @param {any} data
 * @returns {PostResult}
 */
function readPostResult(status, data) {
  if (data?.object === "PostDraft") {
    if (data.status === "PUBLISHED" && data.post?.id) {
      return { status: "published", id: String(data.post.id), shareUrl: data.post.share_url ?? null };
    }
    return { status: "draft", draftId: String(data.draft_id), draftStatus: data.status ?? "UNKNOWN" };
  }
  if (data?.id) return { status: "published", id: String(data.id), shareUrl: data.share_url ?? null };
  throw new Error(`Unexpected Unipile answer (HTTP ${status}): ${JSON.stringify(data).slice(0, 300)}`);
}
