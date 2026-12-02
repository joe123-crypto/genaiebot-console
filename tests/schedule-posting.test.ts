import { describe, expect, it } from "vitest";
import { allWithheld, clashes, nextUp, postingSlots, runEndsAt, runningNow, type DaySlot } from "@/src/domains/schedule";
import { blockedRanges, sendSafety } from "@/src/domains/send-safety";
import { NO_LINE_AVAILABILITY, lineAvailability, type LineAvailabilityMap, type LineStatus } from "@/src/domains/line-availability";

const POSTING: LineStatus = { enabled: true, linked: true, running: true, connected: true };
const PAUSED: LineStatus = { enabled: false, linked: true, running: false, connected: false };
const OFFLINE: LineStatus = { enabled: true, linked: true, running: false, connected: false };
const CONNECTING: LineStatus = { enabled: true, linked: true, running: true, connected: false };
const UNLINKED: LineStatus = { enabled: true, linked: false, running: false, connected: false };

function map(lines: Record<string, LineStatus>): LineAvailabilityMap {
  return { lines: new Map(Object.entries(lines).map(([id, status]) => [id, lineAvailability(status)])), readable: true, observedAt: null };
}

function slot(slug: string, minutes: number, accounts: Record<string, number>): DaySlot {
  const targetCount = Object.values(accounts).reduce((total, count) => total + count, 0);
  return { slug, name: slug, minutes, time: "", targetCount, accounts } as DaySlot;
}

describe("postingSlots", () => {
  const slots = [slot("alpha", 540, { default: 3, ads: 2 })];

  it("changes nothing while the lines cannot be read", () => {
    expect(postingSlots(slots, NO_LINE_AVAILABILITY)).toBe(slots);
    expect(postingSlots(slots, undefined)).toBe(slots);
  });

  it("changes nothing for posting, paused or unreported lines", () => {
    const [same] = postingSlots(slots, map({ default: POSTING, ads: PAUSED }));
    expect(same).toBe(slots[0]);
    expect(postingSlots(slots, map({}))[0]).toBe(slots[0]);
  });

  it.each([["offline", OFFLINE], ["connecting", CONNECTING], ["unlinked", UNLINKED]])(
    "takes a %s line's groups out of the run", (_, status) => {
      const [shorter] = postingSlots(slots, map({ default: POSTING, ads: status }));
      expect(shorter.targetCount).toBe(3);
      expect(shorter.accounts).toEqual({ default: 3 });
      expect(shorter.withheld).toEqual({ groups: 2, lines: ["ads"] });
      expect(runEndsAt(shorter)).toBeLessThan(runEndsAt(slots[0]));
      expect(allWithheld(shorter)).toBe(false);
    });

  it("leaves nothing to run when every group is on a disconnected line", () => {
    const [none] = postingSlots(slots, map({ default: OFFLINE, ads: UNLINKED }));
    expect(none.targetCount).toBe(0);
    expect(none.accounts).toEqual({});
    expect(allWithheld(none)).toBe(true);
  });
});

describe("the day with a line down", () => {
  it("drops an overlap that only the disconnected line's groups caused", () => {
    // 40 groups run ~67m at worst, 10 groups ~27m: the 10:00 start is clear of 09:00 only without ads.
    const slots = [slot("alpha", 540, { default: 10, ads: 30 }), slot("beta", 600, { default: 5 })];
    expect(clashes(slots)).toHaveLength(1);
    expect(clashes(postingSlots(slots, map({ default: POSTING, ads: OFFLINE })))).toEqual([]);
  });

  it("does not let a run with nothing to post run, come next, or clash on the default line", () => {
    const slots = [slot("alpha", 540, { ads: 20 }), slot("beta", 550, { default: 5 })];
    const posted = postingSlots(slots, map({ default: POSTING, ads: OFFLINE }));
    expect(clashes(posted)).toEqual([]);
    expect(runningNow(posted, 545)).toEqual([]);
    expect(nextUp(posted, 500)?.slug).toBe("beta");
  });
});


it("excludes wholly withheld runs from safety warnings and forbidden times", () => {
  const slots = [slot("alpha", 540, { ads: 300 }), slot("beta", 550, { default: 5 })];
  const posted = postingSlots(slots, map({ default: POSTING, ads: OFFLINE }));
  expect(sendSafety(posted)).toEqual([]);
  expect(blockedRanges(posted[0], posted)).toEqual([]);
  expect(blockedRanges(posted[1], posted)).toEqual([]);
});
