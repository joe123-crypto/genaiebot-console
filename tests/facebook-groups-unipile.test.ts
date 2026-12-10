import { describe, expect, it, vi } from "vitest";
import {
  createUnipileClient,
  isRateLimited,
  needsReconnect,
  UnipileError,
} from "../src/lib/facebook-groups/unipile.mjs";

type Call = { url: URL; method: string; headers: Record<string, string>; body: unknown };

function stubFetch(...responses: Array<{ status?: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetch = vi.fn(async (input: URL | string, init: RequestInit = {}) => {
    calls.push({
      url: new URL(String(input)),
      method: init.method ?? "GET",
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const next = queue.shift();
    if (!next) throw new Error("Unexpected request");
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: next.headers,
    });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const client = (fetch: typeof globalThis.fetch) =>
  createUnipileClient({ apiKey: "key_123", baseUrl: "https://api.example.test/v2/", fetch });

describe("Unipile Facebook groups client", () => {
  it("asks for a hosted Facebook sign-in link", async () => {
    const { fetch, calls } = stubFetch({ body: { object: "HostedAuthLink", link: "https://auth.example/abc" } });
    const link = await client(fetch).createConnectLink({
      redirectUri: "http://localhost:8765/connected",
      expiresOn: new Date("2026-12-08T12:00:00Z"),
      state: "s1",
    });
    expect(link).toBe("https://auth.example/abc");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url.href).toBe("https://api.example.test/v2/auth/link");
    expect(calls[0].headers["X-API-KEY"]).toBe("key_123");
    expect(calls[0].body).toEqual({
      providers: "facebook",
      expires_on: "2026-12-08T12:00:00.000Z",
      redirect_uri: "http://localhost:8765/connected",
      state: "s1",
      config: { facebook: { surface: "facebook" } },
    });
  });

  it("asks for a reconnect link for an existing account", async () => {
    const { fetch, calls } = stubFetch({ body: { link: "https://auth.example/re" } });
    await client(fetch).createConnectLink({
      redirectUri: "http://localhost:8765/connected",
      expiresOn: new Date("2026-12-08T12:00:00Z"),
      accountId: "acc_1",
    });
    expect(calls[0].body).toEqual({
      account_id: "acc_1",
      expires_on: "2026-12-08T12:00:00.000Z",
      redirect_uri: "http://localhost:8765/connected",
    });
  });

  it("pages through Facebook accounts by offset", async () => {
    const { fetch, calls } = stubFetch(
      { body: { data: [{ id: "acc_1", name: "One", status: "running", is_locked: false }], has_more: true } },
      { body: { data: [{ id: "acc_2", name: "Two", status: "disconnected", is_locked: true }], has_more: false } },
    );
    const accounts = await client(fetch).listAccounts();
    expect(accounts).toEqual([
      { id: "acc_1", name: "One", status: "running", isLocked: false },
      { id: "acc_2", name: "Two", status: "disconnected", isLocked: true },
    ]);
    expect(calls.map((c) => c.url.searchParams.get("offset"))).toEqual(["0", "100"]);
    expect(calls[0].url.searchParams.get("provider")).toBe("facebook");
  });

  it("searches the account's own groups and returns the next cursor", async () => {
    const { fetch, calls } = stubFetch({
      body: {
        data: [
          { object: "Group", id: 991, name: "Harare Deals", membership_status: "member", members_count: 1200, is_admin: true, profile_url: "https://fb/991" },
        ],
        next_cursor: "c2",
      },
    });
    const page = await client(fetch).searchGroups("acc_1", { keywords: "harare", limit: 10, cursor: "c1" });
    expect(page).toEqual({
      groups: [{ id: "991", name: "Harare Deals", membershipStatus: "member", membersCount: 1200, isAdmin: true, profileUrl: "https://fb/991" }],
      nextCursor: "c2",
    });
    expect(calls[0].url.pathname).toBe("/v2/acc_1/search/groups");
    expect(calls[0].url.searchParams.get("limit")).toBe("10");
    expect(calls[0].url.searchParams.get("cursor")).toBe("c1");
    expect(calls[0].body).toEqual({ keywords: "harare", is_member: true });
  });

  it("refuses a group search without keywords", async () => {
    const { fetch } = stubFetch();
    await expect(client(fetch).searchGroups("acc_1", { keywords: "  " })).rejects.toThrow(/keywords/);
  });

  it("posts text and base64 images into a group", async () => {
    const { fetch, calls } = stubFetch({ status: 201, body: { object: "Post", id: "p1", share_url: "https://fb/p1" } });
    const result = await client(fetch).postToGroup("acc_1", "991", {
      text: "Sale today",
      images: [{ bytes: new Uint8Array([1, 2, 3]), contentType: "image/png", filename: "ad.png" }],
    });
    expect(result).toEqual({ status: "published", id: "p1", shareUrl: "https://fb/p1" });
    expect(calls[0].url.pathname).toBe("/v2/acc_1/groups/991/posts");
    expect(calls[0].body).toEqual({
      text: "Sale today",
      attachments: [{ content: "AQID", content_type: "image/png", filename: "ad.png" }],
    });
  });

  it("sends no attachments field for a text-only post", async () => {
    const { fetch, calls } = stubFetch({ status: 201, body: { id: "p1" } });
    await client(fetch).postToGroup("acc_1", "991", { text: "Hi" });
    expect(calls[0].body).toEqual({ text: "Hi" });
  });

  it("returns a draft when Facebook has not confirmed the post", async () => {
    const { fetch } = stubFetch({ status: 202, body: { object: "PostDraft", draft_id: "d1", status: "PROCESSING" } });
    const result = await client(fetch).postToGroup("acc_1", "991", { text: "Hi" });
    expect(result).toEqual({ status: "draft", draftId: "d1", draftStatus: "PROCESSING" });
  });

  it("resolves a draft into the published post", async () => {
    const { fetch, calls } = stubFetch({
      body: { object: "PostDraft", draft_id: "d1", status: "PUBLISHED", post: { object: "Post", id: "p9", share_url: "https://fb/p9" } },
    });
    const result = await client(fetch).resolvePostDraft("acc_1", "d1");
    expect(result).toEqual({ status: "published", id: "p9", shareUrl: "https://fb/p9" });
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url.pathname).toBe("/v2/acc_1/posts/drafts/d1");
  });

  it("turns Unipile errors into UnipileError with retry-after", async () => {
    const { fetch } = stubFetch({
      status: 429,
      headers: { "retry-after": "30" },
      body: { object: "Error", type: "api/too_many_requests", status: 429, title: "Too many requests", req_id: "r1" },
    });
    const err = await client(fetch).postToGroup("acc_1", "991", { text: "Hi" }).catch((e) => e);
    expect(err).toBeInstanceOf(UnipileError);
    expect(err).toMatchObject({ status: 429, type: "api/too_many_requests", reqId: "r1", retryAfter: 30 });
    expect(isRateLimited(err)).toBe(true);
    expect(needsReconnect(err)).toBe(false);
  });

  it("recognises an account that must sign in again", async () => {
    const { fetch } = stubFetch({ status: 401, body: { type: "provider/invalid_authorization", status: 401, title: "Reconnect" } });
    const err = await client(fetch).postToGroup("acc_1", "991", { text: "Hi" }).catch((e) => e);
    expect(needsReconnect(err)).toBe(true);
    expect(isRateLimited(err)).toBe(false);
    expect(err.retryAfter).toBeNull();
  });

  it("keeps a non-JSON error body readable", async () => {
    const fetch = vi.fn(async () => new Response("Bad gateway", { status: 502 })) as unknown as typeof globalThis.fetch;
    const err = await client(fetch).listAccounts().catch((e) => e);
    expect(err).toMatchObject({ status: 502, detail: "Bad gateway" });
  });
});
