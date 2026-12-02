// @vitest-environment jsdom

import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { setEnabled } = vi.hoisted(() => ({ setEnabled: vi.fn() }));
vi.mock("@/app/campaigns/actions", () => ({ setCampaignEnabledAction: setEnabled }));

import { CampaignStatus, CampaignSwitch, NO_CRON_NOTE, NoCronNotice } from "@/app/campaigns/_components/campaign-switch";
import { campaignOffLabel } from "@/src/lib/format";

function mount(props: Partial<Parameters<typeof CampaignSwitch>[0]> = {}) {
  return render(createElement(CampaignSwitch, {
    slug: "borehole", title: "Borehole", storeEnabled: true, cronEnabled: true,
    gate: { allowed: true }, ...props,
  }));
}

afterEach(() => { cleanup(); setEnabled.mockReset(); });

describe("CampaignSwitch", () => {
  it("asks before turning a campaign off, then switches it", async () => {
    setEnabled.mockResolvedValue({ ok: true });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    const dialog = screen.getByRole("alertdialog", { name: "Turn off Borehole?" });
    expect(dialog.textContent).toMatch(/stops posting from its next run/);
    expect(setEnabled).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Turn off" }).at(-1)!);
    });
    expect(setEnabled).toHaveBeenCalledWith("borehole", false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps the question it asked when a refresh changes the switch underneath", async () => {
    // Another tab turns the campaign off while this one asks "Turn off?".
    setEnabled.mockResolvedValue({ ok: true });
    const view = mount();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    view.rerender(createElement(CampaignSwitch, {
      slug: "borehole", title: "Borehole", storeEnabled: false, cronEnabled: true, gate: { allowed: true },
    }));
    const dialog = screen.getByRole("alertdialog", { name: "Turn off Borehole?" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Turn off" }));
    });
    expect(setEnabled).toHaveBeenCalledWith("borehole", false);
  });

  it("does nothing when the question is cancelled", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(setEnabled).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps the question open on the bot's reasons when it refuses", async () => {
    setEnabled.mockResolvedValue({ ok: false, detail: "refused", problems: ["enabled must be true or false"] });
    mount({ storeEnabled: false });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Turn on" }).at(-1)!);
    });
    expect(setEnabled).toHaveBeenCalledWith("borehole", true);
    expect(screen.getByRole("alert").textContent).toMatch(/enabled must be true or false/);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it("says plainly that the switch cannot make a campaign without a cron post", () => {
    render(createElement("div", null,
      createElement(CampaignStatus, { storeEnabled: true, cronEnabled: false, offLabel: "no cron registered" }),
      createElement(NoCronNotice)));
    expect(screen.getByText("Switched on, but not posting")).toBeTruthy();
    expect(screen.getByText(NO_CRON_NOTE)).toBeTruthy();
  });

  it("is disabled, saying why, when the bot will not take the change", () => {
    mount({ gate: { allowed: false, reason: "The bot does not accept changes to enabled yet." } });
    const button = screen.getByRole("button", { name: "Turn off" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toMatch(/does not accept changes to enabled/);
  });
});

describe("CampaignStatus", () => {
  it.each([
    [{ storeEnabled: true, cronEnabled: true, offLabel: null }, "Posting"],
    [{ storeEnabled: false, cronEnabled: true, offLabel: "switched off" }, "Switched off"],
    [{ storeEnabled: false, cronEnabled: false, offLabel: "switched off · no cron" }, "Switched off"],
    [{ storeEnabled: true, cronEnabled: false, offLabel: "no cron registered" }, "Switched on, but not posting"],
    [{ storeEnabled: true, cronEnabled: true, offLabel: "scheduling pending" }, "Not posting · scheduling pending"],
    // A campaign nobody has put on the timeline is a step still to take, not a
    // cron that failed to register, and must not read the same as one.
    [{ storeEnabled: true, cronEnabled: false, offLabel: "not scheduled" }, "Not posting · not scheduled"],
  ])("names the first thing stopping %j", (props, label) => {
    const { container } = render(createElement(CampaignStatus, props));
    expect(container.textContent).toBe(label);
  });
});

describe("campaignOffLabel", () => {
  it.each([
    [{ enabled: true }, null],
    [{ enabled: false }, "switched off"],
    [{ enabled: false, storeEnabled: false, cronEnabled: true }, "switched off"],
    [{ enabled: false, storeEnabled: true, cronEnabled: false }, "no cron registered"],
    [{ enabled: false, storeEnabled: false, cronEnabled: false }, "switched off · no cron"],
    // `hour: null` is a campaign with no posting time at all.
    [{ enabled: false, storeEnabled: true, cronEnabled: false, hour: null }, "not scheduled"],
    [{ enabled: false, storeEnabled: false, cronEnabled: false, hour: null }, "switched off · not scheduled"],
    [{ enabled: false, storeEnabled: true, cronEnabled: false, hour: 9 }, "no cron registered"],
  ])("names why %j is not posting", (campaign, label) => {
    expect(campaignOffLabel(campaign)).toBe(label);
  });
});
