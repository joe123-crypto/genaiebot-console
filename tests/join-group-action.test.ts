import { beforeEach, expect, it, vi } from "vitest";
import { TEST_ACTOR } from "./auth-fixture";

const mocks = vi.hoisted(() => ({ overview: vi.fn(), join: vi.fn(), accounts: vi.fn(), denial: vi.fn(), writes: true }));
vi.mock("@/src/config", async importOriginal => ({ ...await importOriginal<typeof import("@/src/config")>(), get WRITES_ENABLED() { return mocks.writes; } }));
vi.mock("@/src/lib/workspace-guard", () => ({ writeDenial: mocks.denial }));
vi.mock("@/src/lib/bot-client", async importOriginal => ({
  ...await importOriginal<typeof import("@/src/lib/bot-client")>(), getOverview: mocks.overview, joinWhatsAppGroup: mocks.join,
}));
vi.mock("@/src/lib/account-client", async importOriginal => ({
  ...await importOriginal<typeof import("@/src/lib/account-client")>(), getAccounts: mocks.accounts,
}));
import { joinGroupAction } from "@/app/groups/join-actions";
const link = "https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv";
const id = "12345678-1234-1234-1234-123456789abc";
const line = { id: "ads", configured: true, enabled: true, linked: true, running: true, connected: true };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.writes = true;
  mocks.denial.mockResolvedValue(null);
  mocks.overview.mockResolvedValue({ actions: { joinGroup: true } });
  mocks.accounts.mockResolvedValue({ accounts: [line] });
  mocks.join.mockResolvedValue({ account: "ads", requestId: id, state: "submitted", jid: "123@g.us" });
});
it("uses the selected line and audited actor, with a normalized invitation", async () => {
  const result = await joinGroupAction("ads", `${link}?mode=gi_t`, id);
  expect(result.ok).toBe(true);
  expect(mocks.join).toHaveBeenCalledExactlyOnceWith("ads", link, id, TEST_ACTOR);
});
it("enforces Groups permissions before looking up lines or submitting", async () => {
  mocks.denial.mockResolvedValue({ ok: false, detail: "Groups are read-only." });
  expect(await joinGroupAction("ads", link, id)).toEqual({ ok: false, detail: "Groups are read-only." });
  expect(mocks.accounts).not.toHaveBeenCalled();
  expect(mocks.join).not.toHaveBeenCalled();
});
it("refuses all joins when console writes are switched off", async () => {
  mocks.writes = false;
  expect(await joinGroupAction("ads", link, id)).toEqual({ ok: false, detail: "The console is in read-only mode." });
  expect(mocks.join).not.toHaveBeenCalled();
});
it("reports a lost gateway response as unconfirmed instead of inviting a new submission", async () => {
  const { BotUnavailableError } = await import("@/src/lib/bot-client");
  mocks.join.mockRejectedValue(new BotUnavailableError("Gateway timed out."));
  expect(await joinGroupAction("ads", link, id)).toEqual({ ok: true,
    result: { account: "ads", requestId: id, state: "unconfirmed", jid: null } });
});
it("requires explicit backend capability and a currently active line", async () => {
  mocks.overview.mockResolvedValue({ actions: {} });
  expect((await joinGroupAction("ads", link, id)).ok).toBe(false);
  mocks.overview.mockResolvedValue({ actions: { joinGroup: true } });
  mocks.accounts.mockResolvedValue({ accounts: [{ ...line, connected: false }] });
  expect((await joinGroupAction("ads", link, id)).ok).toBe(false);
  expect(mocks.join).not.toHaveBeenCalled();
});
it("rejects invalid invitations, line IDs and request IDs", async () => {
  for (const args of [["ads", "123@g.us", id], ["../ads", link, id], ["ads", link, "bad-id"]])
    expect((await joinGroupAction(...args as [string, string, string])).ok).toBe(false);
  expect(mocks.join).not.toHaveBeenCalled();
});
