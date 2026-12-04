import { TEST_ACTOR } from "./auth-fixture";
// @vitest-environment jsdom

import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  capChange, capDraftProblems, describeCapChange, draftFromSettings, rotates, storedSettings,
} from "@/src/domains/cap-settings";
import type { CapSettings } from "@/src/lib/types";

const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@/app/settings/actions", () => ({ saveCapSettingsAction: save }));

import { CapSettingsForm } from "@/app/settings/_components/cap-settings-form";

const SETTINGS: CapSettings = {
  enabled: true, defaultActivity: "normal",
  bands: { busy: [6, 10], normal: [4, 6], quiet: [1, 3] },
};

describe("cap settings", () => {
  it("send nothing for an untouched form", () => {
    expect(capChange(draftFromSettings(SETTINGS), SETTINGS)).toEqual({});
  });

  it("send only what changed, in the bot's field names, with the whole band map", () => {
    const draft = draftFromSettings(SETTINGS);
    draft.enabled = false;
    draft.bands.quiet = ["0", "2"];
    expect(capChange(draft, SETTINGS)).toEqual({
      caps_enabled: false,
      bands: { busy: [6, 10], normal: [4, 6], quiet: [0, 2] },
    });
  });

  it.each([
    [{ quiet: ["", "3"] }, /quiet: enter whole numbers/],
    [{ quiet: ["1.5", "3"] }, /quiet: enter whole numbers/],
    [{ quiet: ["-1", "3"] }, /quiet: enter whole numbers/],
    [{ quiet: ["4", "3"] }, /quiet: the low end cannot be above/],
    [{ busy: ["6", "51"] }, /busy: at most 50/],
  ])("name what is wrong with bands %j", (bands, pattern) => {
    const draft = draftFromSettings(SETTINGS);
    Object.assign(draft.bands, bands);
    expect(capDraftProblems(draft, SETTINGS).join(" ")).toMatch(pattern);
  });

  it("refuse a default tier or a set of tiers the bot does not have", () => {
    const draft = { ...draftFromSettings(SETTINGS), defaultActivity: "frantic" };
    expect(capDraftProblems(draft, SETTINGS).join(" ")).toMatch(/default tier must be one of/);
    const extra = draftFromSettings(SETTINGS);
    extra.bands.frantic = ["1", "2"];
    expect(capDraftProblems(extra, SETTINGS).join(" ")).toMatch(/tiers themselves cannot be changed/);
  });

  it("read a bot that predates the switch as already taking turns", () => {
    // `undefined` is falsy: read bare, the form would open offering to turn on
    // something already on -- and the save would then name a field that bot
    // refuses. The whole feature degrades on this one default.
    expect(SETTINGS.rotation).toBeUndefined();
    expect(rotates(SETTINGS)).toBe(true);
    expect(draftFromSettings(SETTINGS).rotation).toBe(true);
    expect(storedSettings(SETTINGS).rotation_enabled).toBe(true);
    expect(capChange(draftFromSettings(SETTINGS), SETTINGS)).toEqual({});
  });

  it("read an explicit switch as it stands", () => {
    const off: CapSettings = { ...SETTINGS, rotation: false };
    expect(rotates(off)).toBe(false);
    expect(draftFromSettings(off).rotation).toBe(false);
    expect(capChange(draftFromSettings(off), off)).toEqual({});
  });

  it("send the rotation switch under the bot's own field name", () => {
    const draft = draftFromSettings(SETTINGS);
    draft.rotation = false;
    expect(capChange(draft, SETTINGS)).toEqual({ rotation_enabled: false });
  });

  it("say what switching the turns off costs", () => {
    expect(describeCapChange({ rotation_enabled: false }, SETTINGS))
      .toEqual(["Rotation off: the same posts are held back every day, "
                + "and those campaigns stop posting to that group."]);
    expect(describeCapChange({ rotation_enabled: true }, SETTINGS))
      .toEqual(["Rotation on: a capped group's scheduled posts take turns, so each one sits out in turn."]);
  });

  it("describe each change in plain words", () => {
    expect(describeCapChange({ caps_enabled: false, activity: "quiet",
                               bands: { busy: [6, 10], normal: [4, 6], quiet: [0, 2] } }, SETTINGS))
      .toEqual([
        "Caps off: every campaign that targets a group posts there every day.",
        "Groups without a tier of their own move from normal to quiet.",
        "quiet: 1–3 becomes 0–2 posts a day.",
      ]);
  });
});

describe("CapSettingsForm", () => {
  afterEach(() => { cleanup(); save.mockReset(); });
  function mount(gate: Parameters<typeof CapSettingsForm>[0]["gate"] = { allowed: true },
                 rotationGate?: Parameters<typeof CapSettingsForm>[0]["rotationGate"],
                 settings: CapSettings = SETTINGS) {
    return render(createElement(CapSettingsForm, { settings, gate, rotationGate }));
  }

  const turns = () => screen.getByRole("checkbox", { name: /take turns/ }) as HTMLInputElement;

  it("saves a band after a yes, sending what the form loaded as expected", async () => {
    save.mockResolvedValue({ ok: true });
    mount();
    const saveButton = screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("quiet at most"), { target: { value: "2" } });
    fireEvent.click(saveButton);
    const dialog = screen.getByRole("alertdialog", { name: "Save cap settings?" });
    expect(within(dialog).getByText("quiet: 1–3 becomes 1–2 posts a day.")).toBeTruthy();
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Save" })); });
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ bands: expect.objectContaining({ quiet: ["1", "2"] }) }),
      storedSettings(SETTINGS),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText(/Saved\. Changes apply from each campaign's next run/)).toBeTruthy();
  });

  it("does not offer to save a band that cannot be stored", () => {
    mount();
    fireEvent.change(screen.getByLabelText("quiet at least"), { target: { value: "5" } });
    expect(screen.getByRole("alert").textContent).toMatch(/low end cannot be above/);
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the question open on the bot's reasons when it refuses", async () => {
    save.mockResolvedValue({ ok: false, detail: "refused", problems: ["bands.quiet must have 0 <= low <= high"] });
    mount();
    fireEvent.click(screen.getByRole("checkbox", { name: /Cap how many adverts/ }));
    expect(screen.getByText(/With caps off/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(save.mock.calls[0][0]).toMatchObject({ enabled: false });
    expect(within(screen.getByRole("alertdialog")).getByRole("alert").textContent).toMatch(/bands.quiet/);
  });

  it("offers the turns switch on, and saves it off after a yes", async () => {
    save.mockResolvedValue({ ok: true });
    mount();
    expect(turns().checked).toBe(true);
    fireEvent.click(turns());
    expect(screen.getByText(/they stop posting to that group/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const dialog = screen.getByRole("alertdialog", { name: "Save cap settings?" });
    expect(within(dialog).getByText(/the same posts are held back every day/)).toBeTruthy();
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Save" })); });
    expect(save.mock.calls[0][0]).toMatchObject({ rotation: false });
    expect(save.mock.calls[0][1]).toEqual(storedSettings(SETTINGS));
  });

  it("hides the turns switch while caps are off, when nothing is ever held back", () => {
    mount();
    fireEvent.click(screen.getByRole("checkbox", { name: /Cap how many adverts/ }));
    expect(screen.queryByRole("checkbox", { name: /take turns/ })).toBeNull();
  });

  it("disables only the turns switch when the bot will not take that one field", () => {
    mount({ allowed: true }, { allowed: false, reason: "The bot does not accept changes to rotation_enabled yet." });
    expect(turns().disabled).toBe(true);
    expect(screen.getByText(/does not accept changes to rotation_enabled/)).toBeTruthy();
    // The rest of the form stays editable: one unsupported field must not
    // take the bands and the default tier down with it.
    expect((screen.getByLabelText("quiet at most") as HTMLInputElement).disabled).toBe(false);
  });

  it("is read-only, saying why, when the bot will not take the change", () => {
    mount({ allowed: false, reason: "The bot has no write key installed, so it cannot save changes yet." });
    expect((screen.getByLabelText("quiet at most") as HTMLInputElement).disabled).toBe(true);
    const help = screen.getByRole("button", { name: /More about Cap how many adverts/ }) as HTMLButtonElement;
    expect(help.disabled).toBe(false);
    expect(help.closest('[aria-disabled="true"]')).toBeNull();
    expect(screen.getByText(/no write key installed/)).toBeTruthy();
  });
});

/* -------------------------------------------------------------- action -- */

describe("saveCapSettingsAction", () => {
  const updateSettings = vi.fn();
  const getOverview = vi.fn();

  async function load(writes = true, current: CapSettings = SETTINGS) {
    vi.resetModules();
    updateSettings.mockReset(); getOverview.mockReset();
    getOverview.mockResolvedValue({ capSettings: current });
    vi.doMock("@/src/config", () => ({ WRITES_ENABLED: writes }));
    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/src/lib/bot-client", () => {
      class BotUnavailableError extends Error {
        detail: string;
        constructor(detail: string) { super(detail); this.detail = detail; }
      }
      return {
        updateSettings, getOverview, getConfiguration: getOverview, BotUnavailableError,
        WriteRefusedError: class extends BotUnavailableError { problems: string[] = []; },
        WritesDisabledError: class extends Error { detail = "writes off"; },
      };
    });
    return (await vi.importActual<typeof import("@/app/settings/actions")>("@/app/settings/actions"))
      .saveCapSettingsAction;
  }

  afterEach(() => {
    for (const name of ["@/src/config", "next/cache", "@/src/lib/bot-client"]) vi.doUnmock(name);
  });

  it("is guarded while writes are off", async () => {
    const action = await load(false);
    expect((await action(draftFromSettings(SETTINGS), storedSettings(SETTINGS))).ok).toBe(false);
    expect(getOverview).not.toHaveBeenCalled();
  });

  it("writes only the changed fields, attributed", async () => {
    const action = await load();
    const draft = { ...draftFromSettings(SETTINGS), defaultActivity: "quiet" };
    expect(await action(draft, storedSettings(SETTINGS))).toEqual({ ok: true });
    expect(updateSettings).toHaveBeenCalledWith({ activity: "quiet" }, { by: TEST_ACTOR });
  });

  it("refuses a change over a newer value in the same field", async () => {
    const action = await load(true, { ...SETTINGS, defaultActivity: "busy" });
    const draft = { ...draftFromSettings(SETTINGS), defaultActivity: "quiet" };
    const outcome = await action(draft, storedSettings(SETTINGS));
    expect(outcome.ok || outcome.detail).toMatch(/changed since this page loaded/);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("is not blocked by a newer value in a field it is not changing", async () => {
    // Someone moved a band since the form loaded; this save only switches caps off.
    const action = await load(true, { ...SETTINGS, bands: { ...SETTINGS.bands, busy: [7, 10] } });
    const draft = { ...draftFromSettings(SETTINGS), enabled: false };
    expect(await action(draft, storedSettings(SETTINGS))).toEqual({ ok: true });
    expect(updateSettings).toHaveBeenCalledWith({ caps_enabled: false }, { by: TEST_ACTOR });
  });

  it("names what is wrong before reaching the bot", async () => {
    const action = await load();
    const draft = draftFromSettings(SETTINGS);
    draft.bands.quiet = ["4", "3"];
    const outcome = await action(draft, storedSettings(SETTINGS));
    expect(outcome.ok ? [] : outcome.problems).toEqual(["quiet: the low end cannot be above the high end."]);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("refuses a malformed request", async () => {
    const action = await load();
    expect((await action({ enabled: "no" } as never, storedSettings(SETTINGS))).ok).toBe(false);
    expect(getOverview).not.toHaveBeenCalled();
  });
});
