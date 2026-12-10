// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { JoinGroup } from "@/app/groups/_components/join-group";

const join = vi.hoisted(() => vi.fn());
vi.mock("@/app/groups/join-actions", () => ({ joinGroupAction: join }));
const line = { id: "ads", number: "+26370000001", enabled: true, linked: true, running: true, connected: true, configured: true };
const link = "https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv";
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ accounts: [line] })));
  join.mockResolvedValue({ ok: true, result: { state: "submitted", account: "ads", requestId: "id", jid: "123@g.us" } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
async function open() {
  render(<JoinGroup gate={{ allowed: true }} />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Join group" })));
  return within(screen.getByRole("dialog"));
}
it("preselects the only active line and reports submission without a group row", async () => {
  const dialog = await open();
  expect((dialog.getByLabelText("WhatsApp line") as HTMLSelectElement).value).toBe("ads");
  fireEvent.change(dialog.getByLabelText("Invite link"), { target: { value: link } });
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Join group" })));
  expect(join).toHaveBeenCalledOnce();
  expect(join.mock.calls[0].slice(0, 2)).toEqual(["ads", link]);
  expect(dialog.getByRole("status").textContent).toBe("Join request sent.");
  fireEvent.click(dialog.getByRole("button", { name: "More about Join result" }));
  expect(screen.getByRole("dialog", { name: "About Join result" }).textContent).toContain("after approval and discovery");
  expect(screen.queryByRole("row")).toBeNull();
});
it("offers only active lines and requires selection when multiple qualify", async () => {
  vi.mocked(fetch).mockResolvedValue(Response.json({ accounts: [line, { ...line, id: "sales" }, { ...line, id: "paused", enabled: false }] }));
  const dialog = await open();
  expect(dialog.queryByRole("option", { name: /paused/ })).toBeNull();
  expect((dialog.getByLabelText("WhatsApp line") as HTMLSelectElement).value).toBe("");
  expect((dialog.getByRole("button", { name: "Join group" }) as HTMLButtonElement).disabled).toBe(true);
});
it("shows how to connect a line when none qualify", async () => {
  vi.mocked(fetch).mockResolvedValue(Response.json({ accounts: [{ ...line, connected: null }] }));
  const dialog = await open();
  expect(dialog.getByRole("link", { name: "Manage lines" }).getAttribute("href")).toBe("/channels");
});
it("does not silently switch to another line when the selected line disconnects", async () => {
  vi.useFakeTimers();
  const dialog = await open();
  vi.mocked(fetch).mockImplementation(async () => Response.json({ accounts: [{ ...line, id: "sales" }] }));
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect((dialog.getByLabelText("WhatsApp line") as HTMLSelectElement).value).toBe("");
  expect(dialog.getByRole("option", { name: /sales/ })).toBeTruthy();
});
it("keeps the invitation and starts a new attempt after a confirmed refusal", async () => {
  join.mockResolvedValue({ ok: false, detail: "Line disconnected." });
  const dialog = await open();
  fireEvent.change(dialog.getByLabelText("Invite link"), { target: { value: link } });
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Join group" })));
  expect(dialog.getByRole("alert").textContent).toContain("Line disconnected");
  expect((dialog.getByLabelText("Invite link") as HTMLInputElement).value).toBe(link);
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Join group" })));
  expect(join.mock.calls[1][2]).not.toBe(join.mock.calls[0][2]);
});
it("treats a lost response as unconfirmed and prevents resubmission", async () => {
  join.mockRejectedValue(new Error("Network lost"));
  const dialog = await open();
  fireEvent.change(dialog.getByLabelText("Invite link"), { target: { value: link } });
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Join group" })));
  expect(dialog.getByRole("status").textContent).toBe("Result unconfirmed.");
  expect(dialog.queryByRole("button", { name: "Join group" })).toBeNull();
});
it("explains why an old backend cannot join groups", () => {
  render(<JoinGroup gate={{ allowed: false, reason: "Deploy the companion bot update." }} />);
  expect((screen.getByRole("button", { name: "Join group" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText("Deploy the companion bot update.")?.closest("[hidden]")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "More about Joining groups" }));
  expect(screen.getByRole("dialog", { name: "About Joining groups" }).textContent).toContain("Deploy the companion bot update.");
});
