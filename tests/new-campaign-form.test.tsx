// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewCampaignForm } from "@/app/campaigns/_components/new-campaign-form";
import { CAMPAIGN_DRAFT_KEY } from "@/src/lib/campaign-draft";
import { resetLineAvailability } from "@/app/_components/use-line-availability";
const mock = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), keep: vi.fn(), files: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mock.push, refresh: mock.refresh }) }));
vi.mock("@/src/lib/campaign-files", () => ({ keepDraftFiles: mock.keep, draftFiles: mock.files, forgetDraftFiles: vi.fn() }));
const groups = [{ jid: "1@g.us", name: "Market One", account: "default", status: "active" as const },
  { jid: "2@g.us", name: "Market Two", account: "ads", status: "active" as const },
  { jid: "3@g.us", name: "Paused", account: "ads", status: "on-hold" as const }];
const props = { groups, gate: { allowed: true as const }, keyPrefix: "workspaces/test-workspace/campaigns/" };
const sha = "a".repeat(64);
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  vi.stubGlobal("crypto", { randomUUID: () => "12345678-1234-1234-1234-123456789abc", subtle: { digest: async () => new Uint8Array(32).buffer } });
  URL.createObjectURL = vi.fn(() => "blob:preview"); URL.revokeObjectURL = vi.fn();
  vi.stubGlobal("fetch", vi.fn());
  mock.files.mockResolvedValue(new Map());
  // The gateway read is shared between screens, so it lives in a module store.
  resetLineAvailability();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetLineAvailability(); });
function fill() {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Sale" } });
  fireEvent.change(screen.getByLabelText("Posting time"), { target: { value: "10:00" } });
  fireEvent.click(screen.getByLabelText(/Market One/)); fireEvent.click(screen.getByLabelText(/Market Two/));
  const file = new File([new Uint8Array([1, 2, 3])], "sale.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([1, 2, 3]).buffer });
  fireEvent.change(screen.getByLabelText("Add pictures"), { target: { files: [file] } });
}
function stashed() {
  return JSON.parse(sessionStorage.getItem(CAMPAIGN_DRAFT_KEY)!);
}
describe("new campaign form", () => {
  it("keeps advanced settings optional and collapsed, and starts disabled", () => {
    const view = render(<NewCampaignForm {...props} />);
    expect(view.container.querySelector("details")?.open).toBe(false);
    expect((screen.getByLabelText("Enabled") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText(/Paused/) as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByLabelText("Line")).toBeNull();
  });
  it("asks for no captions and continues to the caption step instead of creating", async () => {
    const view = render(<NewCampaignForm {...props} />);
    expect(screen.queryByLabelText("Caption 1")).toBeNull();
    expect(screen.queryByRole("button", { name: "Create campaign" })).toBeNull();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(mock.push).toHaveBeenCalledWith("/campaigns/new/caption"));
    expect(stashed().draft).toMatchObject({ enabled: false, name: "Sale", slug: "sale",
      schedule: { time: "10:00", timezone: "Africa/Harare" }, groups: [{ jid: "1@g.us" }, { jid: "2@g.us" }] });
    expect(stashed().draft.captions).toBeUndefined();
    expect(stashed().draft.tracking).toBeUndefined();
    expect(stashed().groupNames).toEqual({ "1@g.us": "Market One", "2@g.us": "Market Two" });
    // Nothing is sent from this step: the pictures are only kept locally. The
    // gateway's own line read is a different question and is allowed.
    expect(vi.mocked(fetch).mock.calls.filter((call) => !String(call[0]).startsWith("/api/account"))).toHaveLength(0);
    expect([...mock.keep.mock.calls[0][0].keys()]).toEqual([stashed().draft.images[0].key]);
    expect(view.container.querySelector("fieldset")!.disabled).toBe(false);
  });
  it("refuses incomplete details without uploading or stashing", async () => {
    render(<NewCampaignForm {...props} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Sale" } });
    fireEvent.change(screen.getByLabelText("Posting time"), { target: { value: "10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Choose between 1 and 20 pictures.");
    expect(sessionStorage.getItem(CAMPAIGN_DRAFT_KEY)).toBeNull();
    expect(mock.push).not.toHaveBeenCalled();
  });
  it("goes on with just a name and a time when the bot needs no pictures or groups", async () => {
    render(<NewCampaignForm {...props} requirements={{ pictures: false, groups: false, schedule: true }} />);
    expect(screen.getByText(/Optional\. Without a picture, each post is the caption as a text message\./)).toBeTruthy();
    expect(screen.getByText(/Optional\. You can add groups later/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Sale" } });
    fireEvent.change(screen.getByLabelText("Posting time"), { target: { value: "10:05" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(mock.push).toHaveBeenCalledWith("/campaigns/new/caption"));
    expect(stashed().draft).toMatchObject({ name: "Sale", images: [], groups: [] });
  });

  it("asks for no posting time when the bot stores a campaign without one", async () => {
    // The whole point of the flow: a campaign is created with no time and does
    // not appear on the timeline until the operator puts it there.
    render(<NewCampaignForm {...props} requirements={{ pictures: false, groups: false, schedule: false }} />);
    expect(screen.queryByLabelText("Posting time")).toBeNull();
    expect(screen.queryByLabelText("Repeat")).toBeNull();
    expect(screen.getByText(/Add it to the Day timeline on Home to choose when it posts/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Sale" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(mock.push).toHaveBeenCalledWith("/campaigns/new/caption"));
    // No invented time rides along in the stash.
    expect(stashed().draft.schedule).toBeUndefined();
  });
  it("keeps the draft on failed refresh and still prepares the details", () => {
    const view = render(<NewCampaignForm {...props} />); fill();
    view.rerender(<NewCampaignForm groups={[]} gate={{ allowed: false, reason: "Unavailable" }} loadError="Busy gateway" />);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Sale");
    expect((screen.getByLabelText(/Market One/) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByAltText("Picture 1: sale.png")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("keeps fields when the pictures cannot be kept and carries nothing forward", async () => {
    mock.keep.mockRejectedValueOnce(new Error("Pictures could not be kept"));
    const view = render(<NewCampaignForm {...props} />); fill();
    fireEvent.submit(view.container.querySelector("form")!);
    await screen.findByText("Pictures could not be kept");
    expect(sessionStorage.getItem(CAMPAIGN_DRAFT_KEY)).toBeNull();
    expect(mock.push).not.toHaveBeenCalled();
    expect(view.container.querySelector("fieldset")!.disabled).toBe(false);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Sale");
  });
  it("refills every detail when the operator steps back from the captions", async () => {
    sessionStorage.setItem(CAMPAIGN_DRAFT_KEY, JSON.stringify({ version: 1, groupNames: { "1@g.us": "Market One" }, draft: {
      requestId: "12345678-1234-1234-1234-123456789abc", slug: "sale", name: "Sale", enabled: true,
      images: [{ filename: "sale.png", key: `workspaces/test-workspace/campaigns/sale/${sha}.png`, sha256: sha, bytes: 3, contentType: "image/png" }],
      schedule: { time: "10:00", timezone: "Africa/Harare", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      groups: [{ jid: "1@g.us" }], comment: "Kept note" } }));
    const kept = new File([new Uint8Array([1, 2, 3])], "sale.png", { type: "image/png" });
    mock.files.mockResolvedValue(new Map([[`workspaces/test-workspace/campaigns/sale/${sha}.png`, kept]]));
    render(<NewCampaignForm {...props} paginated />);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Sale");
    expect((screen.getByLabelText("Enabled") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Posting time") as HTMLInputElement).value).toBe("10:00");
    expect((screen.getByLabelText("Campaign note") as HTMLTextAreaElement).value).toBe("Kept note");
    expect(screen.getByRole("button", { name: "Remove Market One" })).toBeTruthy();
    await waitFor(() => expect(screen.getByAltText("Picture 1: sale.png")).toBeTruthy());
  });
  it("ignores a stash it cannot trust", () => {
    sessionStorage.setItem(CAMPAIGN_DRAFT_KEY, JSON.stringify({ version: 1, draft: { name: "Half a campaign" } }));
    render(<NewCampaignForm {...props} />);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("");
  });
});

/** A campaign can be built toward a line that is about to be started again,
 *  but not toward one that is simply down. */
describe("choosing groups while a line is not posting", () => {
  const account = (id: string, extra: Record<string, unknown> = {}) =>
    ({ id, enabled: true, linked: true, running: true, connected: true, ...extra });

  async function form(ads: Record<string, unknown>) {
    vi.stubGlobal("fetch", vi.fn(async (path: string) => Response.json(
      path === "/api/account-membership"
        ? { lines: [{ id: "default", groupCount: 1 }, { id: "ads", groupCount: 2 }] }
        : { observedAt: "now", accounts: [account("default"), account("ads", ads)] })));
    render(<NewCampaignForm {...props} />);
    await waitFor(() => expect(screen.getByLabelText(/Market Two/).closest("label")?.textContent)
      .toContain("line"));
  }

  const box = (name: RegExp) => screen.getByLabelText(name) as HTMLInputElement;

  it("will not tick a group whose line is disconnected, and says so beside it", async () => {
    await form({ connected: false, running: false });
    expect(box(/Market Two/).disabled).toBe(true);
    expect(screen.getByLabelText(/Market Two/).closest("label")!.textContent).toContain("line disconnected");
    // The connected line's group is untouched.
    expect(box(/Market One/).disabled).toBe(false);
  });

  it("leaves a paused line's group tickable, flagged", async () => {
    await form({ enabled: false, running: false, connected: false });
    const paused = box(/Market Two/);
    expect(paused.disabled).toBe(false);
    expect(screen.getByLabelText(/Market Two/).closest("label")!.textContent).toContain("line paused");
    fireEvent.click(paused);
    expect(paused.checked).toBe(true);
  });

  it("skips a disconnected line when selecting everything that matches", async () => {
    await form({ connected: false, running: false });
    fireEvent.click(screen.getByRole("button", { name: "Select matching active groups" }));
    expect(box(/Market One/).checked).toBe(true);
    expect(box(/Market Two/).checked).toBe(false);
  });

  /** A draft keeps each group's jid, not its line. Reading a line's state off a
   *  restored row means reading it off a guess, and the guess used to be
   *  `default` -- a real line, whose disconnection then condemned every
   *  restored group and offered to drop the lot. */
  it("does not call a restored draft's groups unavailable over a line it never looked up", async () => {
    sessionStorage.setItem(CAMPAIGN_DRAFT_KEY, JSON.stringify({ version: 1, groupNames: { "1@g.us": "Market One" }, draft: {
      requestId: "12345678-1234-1234-1234-123456789abc", slug: "sale", name: "Sale", enabled: true, images: [],
      schedule: { time: "10:00", timezone: "Africa/Harare", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      groups: [{ jid: "1@g.us" }] } }));
    // `default` -- the id the restore used to invent -- is the one that is down.
    const fetch = vi.fn(async (path: string) => Response.json(
      path === "/api/account-membership"
        ? { lines: [{ id: "default", groupCount: 1 }] }
        : { observedAt: "now", accounts: [account("default", { connected: false, running: false })] }));
    vi.stubGlobal("fetch", fetch);
    render(<NewCampaignForm {...props} paginated />);

    // This form prints no line of its own in paginated mode -- the chips carry a
    // name only -- so the read itself is the anchor, flushed before asserting
    // that it changed nothing here.
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/accounts", expect.objectContaining({ cache: "no-store" })));
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Remove Market One" })).toBeTruthy();
  });

  it("still calls a selected group unavailable when its own line is disconnected", async () => {
    // Market Two really is on `ads`, so this is a line that was looked up.
    sessionStorage.setItem(CAMPAIGN_DRAFT_KEY, JSON.stringify({ version: 1, groupNames: { "2@g.us": "Market Two" }, draft: {
      requestId: "12345678-1234-1234-1234-123456789abc", slug: "sale", name: "Sale", enabled: true, images: [],
      schedule: { time: "10:00", timezone: "Africa/Harare", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      groups: [{ jid: "2@g.us" }] } }));
    await form({ connected: false, running: false });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("2@g.us");
    fireEvent.click(screen.getByRole("button", { name: "Remove unavailable groups" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
