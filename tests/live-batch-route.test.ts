import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/live/batch/route";
import { apiOperator } from "@/src/lib/auth";
import { loadWorkspace, targetForWorkspace, NoBotError } from "@/src/lib/workspace";
import type { Workspace } from "@/src/lib/workspace";
vi.mock("@/src/lib/workspace", async original => ({ ...await original<object>(),
  loadWorkspace: vi.fn(), targetForWorkspace: vi.fn((workspace: Workspace) => ({
    baseUrl: workspace.bot!.baseUrl, token: workspace.id, workspaceId: workspace.id })) }));
const roster = { groupRoster: 1, roster: { version: 1, validUntil: "2099-01-01T00:00:00Z" } };
const alice = { id: "wk-alice1", ownerUid: "test-operator", name: "Alice", onboarding: "done" as const, bot: { baseUrl: "https://alice.example" } };
const request = (requests: unknown) => new Request("https://console.example/api/live/batch", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requests }),
});
beforeEach(() => { vi.mocked(loadWorkspace).mockResolvedValue(alice); });
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });
it("authorizes once, deduplicates identical queries and uses one workspace", async () => {
  const fetch = vi.fn(async (url: string) => Response.json({ ...roster, source: url }));
  vi.stubGlobal("fetch", fetch);
  const response = await POST(request([{ id: "a", view: "groups", query: "" }, { id: "b", view: "groups", query: "" }, { id: "c", view: "navigation", query: "" }]));
  expect(response.status).toBe(200);
  expect(loadWorkspace).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ uid: "test-operator" }), { fresh: true });
  expect(targetForWorkspace).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls.every(([url]) => url.startsWith("https://alice.example/"))).toBe(true);
  const data = await response.json();
  expect(data.results[0].data).toEqual(data.results[1].data);
});
it("does not reuse old access after membership is removed", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json(roster)); vi.stubGlobal("fetch", fetch);
  expect((await POST(request([{ id: "a", view: "groups", query: "" }]))).status).toBe(200);
  vi.mocked(loadWorkspace).mockRejectedValueOnce(new Error("removed"));
  expect((await POST(request([{ id: "a", view: "groups", query: "" }]))).status).toBe(503);
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("preserves the empty-workspace response without making a bot request", async () => {
  vi.mocked(targetForWorkspace).mockImplementationOnce(() => { throw new NoBotError(); });
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  const response = await POST(request([{ id: "a", view: "groups", query: "" }]));
  expect(response.status).toBe(409);
  expect((await response.json()).error).toBe("No bot is connected to your workspace yet.");
  expect(fetch).not.toHaveBeenCalled();
});
it("keeps concurrent workspaces separate", async () => {
  vi.mocked(loadWorkspace).mockResolvedValueOnce(alice).mockResolvedValueOnce({ ...alice, id: "wk-bobbb1", bot: { baseUrl: "https://bob.example" } });
  const fetch = vi.fn(async (url: string) => Response.json({ ...roster, url })); vi.stubGlobal("fetch", fetch);
  const [a, b] = await Promise.all([POST(request([{ id: "a", view: "navigation", query: "" }])), POST(request([{ id: "b", view: "navigation", query: "" }]))]);
  expect((await a.json()).results[0].data.url).toContain("alice.example");
  expect((await b.json()).results[0].data.url).toContain("bob.example");
});
it("withholds another member's pairing session from batched account reads", async () => {
  vi.mocked(loadWorkspace).mockResolvedValue({ ...alice, lines: { linkedBy: {}, sessions: {
    "private-pairing-session": { uid: "another-member", name: "Member", accountId: "default", expiresAt: Date.now() + 60_000 },
  } } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ observedAt: "2026-12-13T12:00:00Z", accounts: [{
    id: "default", number: null, enabled: true, linked: false, running: false, connected: false,
    repliesEnabled: false, hasError: false, startBlockedReason: null, pairingSessionId: "private-pairing-session",
  }] })));
  const response = await POST(request([{ id: "accounts", view: "accounts", query: "" }]));
  const result = (await response.json()).results[0];
  expect(result.status).toBe(200);
  expect(result.data.accounts[0].pairingSessionId).toBeNull();
  expect(JSON.stringify(result)).not.toContain("private-pairing-session");
});
it.each([
  { queries: [{ id: "x", view: "accounts/link-sessions/private", query: "" }] },
  { queries: [{ id: "x", view: "groups", query: "", baseUrl: "https://elsewhere.example" }] },
  { queries: Array.from({ length: 21 }, (_, id) => ({ id: String(id), view: "groups", query: "" })) },
])("rejects arbitrary paths, addresses and oversized batches", async ({ queries }) => {
  const response = await POST(request(queries));
  expect(response.status).toBe(400);
  expect(loadWorkspace).not.toHaveBeenCalled();
});

it("returns the session guard's refusal before reading anything", async () => {
  vi.mocked(apiOperator).mockResolvedValueOnce(Response.json({ error: "Sign in" }, { status: 401 }));
  expect((await POST(request([{ id: "a", view: "groups", query: "" }]))).status).toBe(401);
  expect(loadWorkspace).not.toHaveBeenCalled();
});
