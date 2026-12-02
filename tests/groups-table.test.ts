// @vitest-environment jsdom

import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GroupsTable } from "@/app/groups/_components/groups-table";
import { DEFAULT_GROUP_FILTER } from "@/src/domains/group-filter";
import type { Group, GroupMetrics } from "@/src/lib/types";

function group(overrides: Partial<Group> & Pick<Group, "jid">): Group {
  return {
    name: null,
    source: "whatsapp",
    status: "active",
    activity: "normal",
    account: "default",
    dailyCapOverride: null,
    promos: [],
    weekly: {},
    note: null,
    cap: 2,
    replyScore: null,
    allowedToday: [],
    ...overrides,
  };
}

const market = group({ jid: "120363111@g.us", name: "Harare Market", promos: ["borehole"] });
const nameless = group({ jid: "120363222@g.us", account: "ads", activity: "busy" });
const held = group({ jid: "120363333@g.us", name: "Held Back", status: "on-hold", account: "ads" });
const groups = [market, nameless, held];

const props = {
  groups,
  disabledPromos: [] as string[],
  writesEnabled: false,
  initialFilter: DEFAULT_GROUP_FILTER,
};

const metrics: GroupMetrics = {
  dailyMessageCount: 1234, memberCount: 256, coverage: "complete",
  windowStart: "2026-11-08T12:00:00.000Z", asOf: "2026-11-09T12:00:00.000Z",
  memberCountObservedAt: "2026-11-09T11:00:00.000Z",
};

function mount(overrides: Partial<Parameters<typeof GroupsTable>[0]> = {}) {
  return render(createElement(GroupsTable, { ...props, ...overrides }));
}

/** Body rows only — the header row is in its own section. */
function rows() {
  const [body] = screen.getAllByRole("rowgroup").slice(1);
  return within(body).queryAllByRole("row");
}
function names() {
  return rows()
    .map((row) => row.querySelector(".cell-strong")?.textContent ?? "")
    .filter(Boolean);
}
const searchBox = () => screen.getByRole("searchbox");
const count = () => screen.getByRole("status").textContent;

function pick(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function type(value: string) {
  fireEvent.change(searchBox(), { target: { value } });
}

beforeEach(() => {
  window.history.replaceState(null, "", "/groups");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("rendering", () => {
  it("lists every group, needing a decision first", () => {
    mount();
    expect(names()).toEqual(["Held Back", "Harare Market", "Unnamed group"]);
    expect(count()).toBe("Showing all 3 groups");
  });

  it("adds the actions column only when writes are on", () => {
    mount();
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
    cleanup();
    mount({ writesEnabled: true });
    expect(screen.getAllByRole("button", { name: /^Delete/ })).toHaveLength(3);
    // A nameless row confirms by jid, which is the only thing unique to it.
    expect(screen.getByRole("button", { name: "Delete 120363222" })).toBeTruthy();
  });

  it("renders already filtered when the server parsed a filter from the URL", () => {
    mount({ initialFilter: { ...DEFAULT_GROUP_FILTER, status: "on-hold" } });
    expect(names()).toEqual(["Held Back"]);
  });
});

// Phones hide the facets, the table key and an empty selection bar with CSS
// keyed on the state below; jsdom applies no media queries, so these pin the
// hooks that CSS relies on.
describe("the phone layout", () => {
  const toggle = () => screen.getByRole("button", { name: /^Filters/ });

  it("keeps the facets behind a Filters button that starts closed", () => {
    const { container } = mount();
    const root = container.querySelector(".groups-results")!;
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(root.classList.contains("options-open")).toBe(false);

    const panel = document.getElementById(toggle().getAttribute("aria-controls")!)!;
    for (const label of ["Status", "Line", "Campaign", "Tier"]) {
      expect(panel.contains(screen.getByLabelText(label))).toBe(true);
    }
    expect(panel.contains(screen.getByRole("button", { name: "Clear filters" }))).toBe(true);
    expect(panel.contains(searchBox())).toBe(false);

    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(root.classList.contains("options-open")).toBe(true);
    fireEvent.click(toggle());
    expect(root.classList.contains("options-open")).toBe(false);
  });

  it("counts the facets still narrowing the table, but not the visible search", () => {
    mount({ initialFilter: { ...DEFAULT_GROUP_FILTER, q: "held", status: "on-hold", tier: "busy" } });
    expect(toggle().textContent).toBe("Filters2 active");
    cleanup();
    mount({ initialFilter: { ...DEFAULT_GROUP_FILTER, q: "held" } });
    expect(toggle().textContent).toBe("Filters");
  });

  it("marks the selection bar empty until a group is ticked", () => {
    const { container } = render(createElement(GroupsTable, {
      ...props, writesEnabled: true, campaignGate: { allowed: true },
    }));
    const bar = () => container.querySelector(".group-assignment-controls")!;
    expect(bar().classList.contains("is-empty")).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /^Select Harare Market/ }));
    expect(bar().classList.contains("is-empty")).toBe(false);
  });
});

describe("group observations and More", () => {
  it("shows DMC and members, distinguishing zero from unavailable and partial from complete", () => {
    mount({ groups: [group({ jid: "1@g.us", name: "Busy", metrics }),
      group({ jid: "2@g.us", name: "Quiet", metrics: { ...metrics, dailyMessageCount: 0, memberCount: 0, coverage: "partial" } }),
      group({ jid: "3@g.us", name: "Old bot" })] });
    expect(screen.getByRole("columnheader", { name: "Daily Message Count" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Members" })).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Note" })).toBeNull();
    const body = rows();
    expect(within(body[0]).getByText("1,234")).toBeTruthy();
    expect(within(body[0]).getByText("256")).toBeTruthy();
    expect(within(body[1]).getAllByText("0")).toHaveLength(2);
    expect(within(body[1]).getByText("Partial")).toBeTruthy();
    expect(within(body[2]).getAllByText("—")).toHaveLength(2);
    expect(within(body[2]).queryByText("Partial")).toBeNull();
  });

  it("expands the complete note and telemetry details in read-only mode, surviving refresh and filtering", () => {
    const note = "A complete operator note\nwith a second line and no truncation.";
    const entry = group({ jid: "1@g.us", name: "Market", note, metrics });
    const view = mount({ groups: [entry] });
    const button = screen.getByRole("button", { name: "More about Market" });
    const detailId = button.getAttribute("aria-controls")!;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(detailId)?.hidden).toBe(true);
    button.focus(); fireEvent.click(button);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const details = document.getElementById(detailId)!;
    expect(details.hidden).toBe(false);
    expect(details.textContent).toContain(note);
    expect(within(details).getByText("1@g.us")).toBeTruthy();
    expect(within(details).getByText(/Complete —/)).toBeTruthy();
    expect(within(details).getByText(/2026-11-08 14:00 Africa\/Harare to 2026-11-09 14:00 Africa\/Harare/)).toBeTruthy();
    expect(details.querySelector("td")?.colSpan).toBe(9);

    type("market");
    view.rerender(createElement(GroupsTable, { ...props, groups: [{ ...entry, metrics: { ...metrics, dailyMessageCount: 1250 } }], initialFilter: { ...DEFAULT_GROUP_FILTER } }));
    expect(screen.getByRole("button", { name: "More about Market" }).getAttribute("aria-expanded")).toBe("true");
    expect((searchBox() as HTMLInputElement).value).toBe("market");
    expect(screen.getByText("1,250")).toBeTruthy();
    type("absent"); type("market");
    expect(screen.getByRole("button", { name: "More about Market" }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "More about Market" }));
    expect(document.getElementById(detailId)?.hidden).toBe(true);
  });

  it("marks old member counts stale and explains partial or unavailable observations", () => {
    mount({ groups: [group({ jid: "1@g.us", name: "Market", metrics: { ...metrics, coverage: "partial", memberCountObservedAt: "2026-11-09T08:00:00Z" } })] });
    expect(screen.getByText("Stale")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More about Market" }));
    expect(screen.getByText(/Partial — initial collection/)).toBeTruthy();
    cleanup();
    mount({ groups: [group({ jid: "1@g.us", name: "Market" })] });
    fireEvent.click(screen.getByRole("button", { name: "More about Market" }));
    expect(screen.getByText("No note.")).toBeTruthy();
    expect(screen.getByText(/Unavailable — no activity/)).toBeTruthy();
  });

  it("spans empty results across the correct columns with and without actions", () => {
    for (const writesEnabled of [false, true]) {
      mount({ groups: [], writesEnabled });
      expect(screen.getByText("No groups on record.").closest("td")?.colSpan).toBe(writesEnabled ? 10 : 9);
      cleanup();
    }
  });
});

describe("searching", () => {
  it("narrows as the key goes down, with no timers involved", () => {
    mount();
    type("harare");
    expect(names()).toEqual(["Harare Market"]);
    expect(count()).toBe("Showing 1 of 3 groups");
  });

  it("finds a group by its id", () => {
    mount();
    type("120363222");
    expect(names()).toEqual(["Unnamed group"]);
  });

  it("says so when nothing matches", () => {
    mount();
    type("nothing here");
    expect(names()).toEqual([]);
    expect(screen.getByText("No group matches these filters.")).toBeTruthy();
  });

  it("distinguishes an empty record from an empty result", () => {
    mount({ groups: [] });
    expect(screen.getByText("No groups on record.")).toBeTruthy();
  });
});

describe("facets", () => {
  it("narrows by line, tier, campaign and status", () => {
    mount();
    pick("Line", "ads");
    expect(names()).toEqual(["Held Back", "Unnamed group"]);

    pick("Tier", "busy");
    expect(names()).toEqual(["Unnamed group"]);

    pick("Tier", "");
    pick("Line", "");
    pick("Campaign", "borehole");
    expect(names()).toEqual(["Harare Market"]);

    pick("Campaign", "");
    pick("Status", "needs-decision");
    expect(names()).toEqual(["Held Back"]);
  });

  it("combines a search with a facet", () => {
    mount();
    pick("Line", "ads");
    type("held");
    expect(names()).toEqual(["Held Back"]);
  });

  it("keeps a selected line whose groups have gone, and says the filter is empty", () => {
    mount({ initialFilter: { ...DEFAULT_GROUP_FILTER, line: "retired" } });
    const select = screen.getByLabelText("Line") as HTMLSelectElement;
    expect(select.value).toBe("retired");
    expect(within(select).getByText("retired (no groups)")).toBeTruthy();
    expect(screen.getByText("No group matches these filters.")).toBeTruthy();
  });

  it("disables a facet that has nothing to offer", () => {
    mount({ groups: [] });
    expect((screen.getByLabelText("Campaign") as HTMLSelectElement).disabled).toBe(true);
  });

  it("marks a switched-off campaign in the list", () => {
    mount({ disabledPromos: ["borehole"] });
    expect(within(screen.getByLabelText("Campaign")).getByText("Borehole (off)")).toBeTruthy();
  });
});

describe("clearing", () => {
  it("is off until something is filtered, then restores every row", () => {
    mount();
    const clear = () => screen.getByRole("button", { name: "Clear filters" }) as HTMLButtonElement;
    expect(clear().disabled).toBe(true);

    type("harare");
    pick("Line", "default");
    expect(clear().disabled).toBe(false);

    fireEvent.click(clear());
    expect(names()).toHaveLength(3);
    expect((searchBox() as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Line") as HTMLSelectElement).value).toBe("");
  });

  it("hands focus back to the search box, which the disabled button cannot keep", () => {
    mount();
    type("harare");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(document.activeElement).toBe(searchBox());
  });
});

describe("the URL", () => {
  function settle() {
    act(() => {
      vi.advanceTimersByTime(300);
    });
  }

  it("carries the filter once typing pauses", () => {
    vi.useFakeTimers();
    mount();
    type("market");
    pick("Line", "ads");
    settle();
    expect(window.location.pathname + window.location.search).toBe("/groups?q=market&line=ads");
  });

  it("goes back to a clean path when the filter is cleared", () => {
    vi.useFakeTimers();
    mount();
    type("market");
    settle();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    settle();
    expect(window.location.search).toBe("");
  });

  it("leaves a parameter it knows nothing about alone", () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/groups?date=2026-11-07");
    mount();
    type("market");
    settle();
    expect(window.location.search).toContain("date=2026-11-07");
    expect(window.location.search).toContain("q=market");
  });

  it("writes no history entry when nothing changed", () => {
    vi.useFakeTimers();
    mount();
    const replace = vi.spyOn(window.history, "replaceState");
    settle();
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("the 60s refresh", () => {
  it("leaves the filter, the typed query and the focus alone", () => {
    // AutoRefresh re-renders the server page from the SAME url, so the filter
    // it parses comes back equal. Anything that reseeded state from it would
    // reset the box mid-keystroke.
    const view = mount();
    type("harare");
    pick("Line", "default");
    searchBox().focus();

    view.rerender(
      createElement(GroupsTable, {
        ...props,
        groups: [...groups, group({ jid: "120363999@g.us", name: "Brand New" })],
        initialFilter: { ...DEFAULT_GROUP_FILTER },
      }),
    );

    expect((searchBox() as HTMLInputElement).value).toBe("harare");
    expect((screen.getByLabelText("Line") as HTMLSelectElement).value).toBe("default");
    expect(document.activeElement).toBe(searchBox());
    expect(names()).toEqual(["Harare Market"]);
  });

  it("does not snap back a search typed since the url was last written", () => {
    // The nasty interleaving: the debounce has put ?q=harare in the url, more
    // has been typed since, and the refresh lands carrying that older query.
    vi.useFakeTimers();
    const view = mount();
    type("harare");
    act(() => {
      vi.advanceTimersByTime(300);
    });
    type("harare market");

    view.rerender(
      createElement(GroupsTable, {
        ...props,
        initialFilter: { ...DEFAULT_GROUP_FILTER, q: "harare" },
      }),
    );

    expect((searchBox() as HTMLInputElement).value).toBe("harare market");
  });
});

describe("a link followed while already on the page", () => {
  it("applies the filter it asked for", () => {
    // A Needs attention link re-renders this table rather than remounting it,
    // so an initial-only filter would leave the url and the rows disagreeing.
    const view = mount();
    expect(names()).toHaveLength(3);

    view.rerender(
      createElement(GroupsTable, {
        ...props,
        initialFilter: { ...DEFAULT_GROUP_FILTER, status: "on-hold" },
      }),
    );

    expect(names()).toEqual(["Held Back"]);
    expect((screen.getByLabelText("Status") as HTMLSelectElement).value).toBe("on-hold");
  });

  it("replaces a filter the operator had already set", () => {
    const view = mount();
    type("harare");
    expect(names()).toEqual(["Harare Market"]);

    view.rerender(
      createElement(GroupsTable, {
        ...props,
        initialFilter: { ...DEFAULT_GROUP_FILTER, status: "on-hold" },
      }),
    );

    expect((searchBox() as HTMLInputElement).value).toBe("");
    expect(names()).toEqual(["Held Back"]);
  });

  it("brings new rows in under the filter already set", () => {
    const view = mount();
    pick("Line", "ads");
    expect(names()).toEqual(["Held Back", "Unnamed group"]);

    view.rerender(
      createElement(GroupsTable, {
        ...props,
        groups: [...groups, group({ jid: "120363999@g.us", name: "Fresh Ads", account: "ads" })],
      }),
    );
    expect(names()).toEqual(["Held Back", "Unnamed group", "Fresh Ads"]);
    expect(count()).toBe("Showing 3 of 4 groups");
  });
});

describe("a campaign held back by today's cap", () => {
  afterEach(cleanup);

  /** Four campaigns, an allowance of two: two post, two wait their turn. */
  const norton = group({
    jid: "120363304@g.us",
    name: "Norton Group business",
    promos: ["pos", "appliance-repairs", "toaster-construction", "genaie"],
    cap: 2,
    allowedToday: ["pos", "appliance-repairs"],
    rotation: { cycleDays: 3, nextDay: { "toaster-construction": "2026-11-17" } },
  });

  /** The campaign chip itself: `span.tag`, not the `.tag-row` around it nor
   *  the `.tag-turn` marker inside it. */
  function chip(name: string) {
    const found = [...document.querySelectorAll<HTMLElement>("span.tag")]
      .filter((node) => node.textContent?.startsWith(name));
    expect(found).toHaveLength(1);
    return found[0];
  }

  function mountNorton(overrides: Partial<Parameters<typeof GroupsTable>[0]> = {}) {
    return render(createElement(GroupsTable, {
      ...props, groups: [norton], disabledPromos: ["genaie"], ...overrides,
    }));
  }

  it("names the day it next posts, on the bot's own calendar", () => {
    mountNorton();
    expect(chip("Toaster Construction").title).toBe("held back by today's cap — next posts Tue 17 Nov");
  });

  it("says the group is full instead of naming a turn, once its posts are gone", () => {
    // A cap is posts a day: with none left no campaign reaches this group
    // again today, so the day the rotation would have named is not the answer.
    mountNorton({ groups: [{ ...norton, postsToday: 2, capRemaining: 0 }] });
    expect(chip("Toaster Construction").title)
      .toBe("held back by today's cap — the group has had all of today's posts");
  });

  it("shows how much of a group's cap the day has used", () => {
    mountNorton({ groups: [{ ...norton, postsToday: 1, capRemaining: 1 }] });
    expect(screen.getByText("1 of 2 used")).toBeTruthy();
  });

  it("says nothing about usage when the bot does not report it", () => {
    // An older bot sends no count; "0 of 2 used" would be a claim it never made.
    mountNorton();
    expect(screen.queryByText(/of 2 used/)).toBeNull();
  });

  it("is told apart from a campaign that posts and one that is switched off", () => {
    mountNorton();
    expect(chip("Pos").className).toContain("tag-on");
    expect(chip("Genaie").className).toContain("tag-off");
    const waiting = chip("Toaster Construction");
    expect(waiting.className).toContain("tag-held");
    expect(waiting.className).not.toContain("tag-off");
    // The marker, so the three states do not rest on colour alone.
    expect(waiting.textContent).toContain("⟳");
    expect(chip("Pos").textContent).not.toContain("⟳");
  });

  it("says the campaign keeps waiting when turns are switched off", () => {
    mountNorton({ rotates: false });
    expect(chip("Toaster Construction").title)
      .toBe("held back by today's cap — turns are off, so this campaign always sits out");
    expect(screen.getByText(/turns are off in Settings/)).toBeTruthy();
  });

  it("falls back to naming the behaviour when the bot sends no look-ahead", () => {
    mountNorton({ groups: [{ ...norton, rotation: undefined }] });
    expect(chip("Toaster Construction").title).toBe("held back by today's cap — campaigns take turns");
  });

  it("promises nothing for a campaign the rotation does not cover", () => {
    // Appliance Repairs posts today, so it carries no next day and no marker.
    mountNorton();
    expect(chip("Appliance Repairs").title).toBe("posts today");
  });
});

it("returns to the first result after filters change, but preserves position on live updates", () => {
  const scrollRef = { current: null as HTMLDivElement | null };
  const view = render(createElement(GroupsTable, { ...props, scrollRef }));
  scrollRef.current!.scrollTop = 500;
  view.rerender(createElement(GroupsTable, { ...props, groups: [...groups], scrollRef }));
  expect(scrollRef.current!.scrollTop).toBe(500);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Market" } });
  expect(scrollRef.current!.scrollTop).toBe(0);
});

/**
 * A group's own status comes from the bot; whether its line is posting comes
 * from the gateway. The table used to show only the first, so every group on a
 * paused or dead line still read Active and still offered a tick box.
 */
describe("a group whose WhatsApp line is not posting", () => {
  const map = (standing: "paused" | "offline") => ({
    readable: true,
    observedAt: "now",
    lines: new Map([["ads", standing === "paused"
      ? { label: "Paused", tone: "pill-warning", standing: "paused" as const }
      : { label: "Disconnected", tone: "pill-warning", standing: "offline" as const }]]),
  });
  const assignable = {
    writesEnabled: true, campaignGate: { allowed: true as const },
    remote: { onFilter: () => {}, total: 3, lines: [], campaigns: [], tiers: [] },
  };
  const addButton = (label: string) =>
    screen.getByRole("button", { name: `Add campaign to ${label}` }) as HTMLButtonElement;

  it("holds a disconnected line's groups back, and says how many without claiming a total", () => {
    mount({ lines: map("offline") });
    // Both ads rows are gone; the default line's row is untouched.
    expect(names()).toEqual(["Harare Market"]);
    expect(screen.getByText("2 of the groups loaded are hidden: their line is not connected.")).toBeDefined();
    // The server's own count is never recomputed from what is on screen.
    expect(screen.getByText("Showing 1 of 3 groups")).toBeDefined();
  });

  it("offers to list them", () => {
    const shown = vi.fn();
    mount({ lines: map("offline"), onShowHidden: shown });
    fireEvent.click(screen.getByRole("button", { name: "Show them" }));
    expect(shown).toHaveBeenCalled();
  });

  it("lists them on request, marked with the line's own pill", () => {
    mount({ lines: map("offline"), showHidden: true });
    expect(names()).toEqual(["Held Back", "Harare Market", "Unnamed group"]);
    const marked = rows().filter((row) => row.className.includes("row-line-off"));
    expect(marked).toHaveLength(2);
    expect(within(marked[0]).getByText("Disconnected").className).toContain("line-pill");
    // The bot's own claim about the group is left exactly as it was.
    expect(within(marked[0]).getByText("On hold")).toBeDefined();
  });

  it("will not let a disconnected line's group be put into a campaign", () => {
    mount({ ...assignable, lines: map("offline"), showHidden: true });
    expect(addButton("Harare Market").disabled).toBe(false);
    const dead = addButton("120363222");
    expect(dead.disabled).toBe(true);
    expect(dead.title).toBe("ads is disconnected, so nothing posts from it. Relink it on WhatsApp lines.");
    // Nothing to tick either: a selection could only build toward a dead line.
    expect(screen.queryByRole("checkbox", { name: /Select 120363222/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /Select Harare Market/ })).toBeDefined();
  });

  it("keeps a paused line's groups listed, marked, and still assignable", () => {
    // A pause is deliberate and one click on the Lines page undoes it, so a
    // campaign may still be built toward it. Nothing is hidden.
    mount({ ...assignable, lines: map("paused") });
    expect(names()).toEqual(["Harare Market", "Unnamed group", "Held Back"]);
    expect(screen.queryByText(/groups loaded are hidden/)).toBeNull();
    expect(screen.getAllByText("Paused").every((pill) => pill.className.includes("line-pill"))).toBe(true);
    expect(addButton("120363222").disabled).toBe(false);
    expect(screen.getByRole("checkbox", { name: /Select 120363222/ })).toBeDefined();
  });

  it("leaves everything alone when the gateway has not been read", () => {
    for (const lines of [undefined, null, { readable: false, observedAt: null, lines: new Map() }]) {
      mount({ ...assignable, lines });
      expect(names()).toEqual(["Harare Market", "Unnamed group", "Held Back"]);
      expect(screen.queryByText(/groups loaded are hidden/)).toBeNull();
      expect(addButton("120363222").disabled).toBe(false);
      cleanup();
    }
  });

  it("says why the table is empty when a fault emptied it", () => {
    mount({ groups: [nameless], lines: map("offline") });
    expect(screen.getByText("Every group here is on a line that is not connected.")).toBeDefined();
  });
});
