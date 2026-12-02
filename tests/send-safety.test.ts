import { describe, expect, it } from "vitest";
import {
  SEND_SAFETY_LIMITS,
  blockedRanges,
  blockingRange,
  freeSpans,
  nearestAllowed,
  sendSafety,
} from "@/src/domains/send-safety";
import type { DaySlot } from "@/src/domains/schedule";
import { clockLabel } from "@/src/lib/format";

/** Five groups on the default line: a 20-minute worst case, so every expected
 *  number below is readable by hand. */
function slot(slug: string, minutes: number, partial: Partial<DaySlot> = {}): DaySlot {
  return {
    slug,
    name: `${slug}-promo`,
    time: clockLabel(minutes),
    minutes,
    targetCount: 5,
    accounts: { default: 5 },
    ...partial,
  };
}

const ids = (slots: DaySlot[], context = {}) => sendSafety(slots, context).map((warning) => warning.id);

describe("times a run may not be moved to", () => {
  it("forbids the span around a run sharing its line", () => {
    // other occupies 600-620; the moved run needs 20 min and a 30 min quiet gap
    // on each side, so its start is forbidden across (550, 650).
    const ranges = blockedRanges(slot("alpha", 540), [slot("beta", 600)]);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]).toMatchObject({ from: 550, to: 650, line: "default" });
    expect(ranges[0].because.slug).toBe("beta");
  });

  it("leaves two campaigns on different lines free to sit at the same minute", () => {
    const ads = slot("beta", 540, { accounts: { ads: 5 } });
    expect(blockedRanges(slot("alpha", 540), [ads])).toEqual([]);
    expect(nearestAllowed(540, blockedRanges(slot("alpha", 540), [ads]), 1)).toBe(540);
  });

  it("ignores a shared line both runs barely touch", () => {
    const mine = slot("alpha", 540, { targetCount: 50, accounts: { default: 48, ads: 2 } });
    const theirs = slot("beta", 545, { targetCount: 20, accounts: { ads: 2 } });
    expect(blockedRanges(mine, [theirs])).toEqual([]);
  });

  it("forbids it once the shared line carries more than a brush", () => {
    const mine = slot("alpha", 540, { targetCount: 50, accounts: { default: 45, ads: 5 } });
    const theirs = slot("beta", 545, { targetCount: 20, accounts: { ads: 20 } });
    expect(blockedRanges(mine, [theirs]).map((range) => range.line)).toEqual(["ads"]);
  });

  it("splits a span that crosses midnight instead of wrapping it onto itself", () => {
    const ranges = blockedRanges(slot("alpha", 300), [slot("beta", 1400)]);
    expect(ranges.map((range) => [range.from, range.to])).toEqual([[0, 10], [1350, 1440]]);
  });

  it("ignores runs that are paused, skipped or deleted", () => {
    const off = [
      slot("beta", 600, { paused: true }),
      slot("gamma", 600, { skipped: true }),
      slot("delta", 600, { deleted: true }),
      slot("epsilon", 600, { campaignEnabled: false }),
    ];
    expect(blockedRanges(slot("alpha", 540), off)).toEqual([]);
  });

  it("never forbids a run against itself", () => {
    const alpha = slot("alpha", 540);
    expect(blockedRanges(alpha, [alpha])).toEqual([]);
  });
});

describe("jumping over a forbidden time", () => {
  const ranges = blockedRanges(slot("alpha", 540), [slot("beta", 600)]);

  it("leaves a legal time alone", () => {
    expect(nearestAllowed(540, ranges, 1)).toBe(540);
    expect(nearestAllowed(700, ranges, -1)).toBe(700);
  });

  it.each([1436, 1437, 1438, 1439])("preserves legal typed time %i near midnight", (minutes) => {
    expect(nearestAllowed(minutes, [])).toBe(minutes);
    expect(nearestAllowed(minutes, ranges)).toBe(minutes);
  });

  it("comes out the far side when dragged forwards", () => {
    expect(nearestAllowed(560, ranges, 1)).toBe(650);
    expect(nearestAllowed(640, ranges, 1)).toBe(650);
  });

  it("falls back to the near edge when dragged backwards", () => {
    expect(nearestAllowed(640, ranges, -1)).toBe(550);
    expect(nearestAllowed(560, ranges, -1)).toBe(550);
  });

  it("takes the closer edge when there is no direction of travel", () => {
    expect(nearestAllowed(560, ranges, 0)).toBe(550);
    expect(nearestAllowed(640, ranges, 0)).toBe(650);
  });

  it("lands on the five-minute grid the timeline already uses", () => {
    const odd = blockedRanges(slot("alpha", 540), [slot("beta", 603)]);
    expect(nearestAllowed(600, odd, 1) % 5).toBe(0);
    expect(nearestAllowed(600, odd, -1) % 5).toBe(0);
  });

  it("hands the time back untouched when the whole day is forbidden", () => {
    // A run long enough to cover the clock leaves nowhere legal to stand; the
    // bar has to stay draggable and let the warning card explain.
    const all = blockedRanges(slot("alpha", 540), [slot("beta", 0, { targetCount: 1400, accounts: { default: 1400 } })]);
    expect(freeSpans(all)).toEqual([]);
    expect(nearestAllowed(600, all, 1)).toBe(600);
  });

  it("names the run that forbids where a drag landed", () => {
    expect(blockingRange(600, ranges)?.because.slug).toBe("beta");
    expect(blockingRange(540, ranges)).toBeUndefined();
  });
});

describe("what moving a bar cannot fix", () => {
  it("reports a line scheduled past the daily ceiling", () => {
    const busy = slot("alpha", 540, { targetCount: 300, accounts: { default: 300 } });
    const warnings = sendSafety([busy]);
    const daily = warnings.find((warning) => warning.id === "line-daily:default");
    expect(daily?.severity).toBe("danger");
    expect(daily?.text).toContain("300 messages");
  });

  it("stays quiet about a line well inside it", () => {
    expect(ids([slot("alpha", 540), slot("beta", 700)])).toEqual([]);
  });

  it("reports a line's busiest hour", () => {
    const warnings = sendSafety([slot("alpha", 540, { targetCount: 80, accounts: { default: 80 } })]);
    expect(warnings.find((warning) => warning.id === "line-hour:default")?.severity).toBe("danger");
  });

  it("counts only the groups a campaign puts on each line", () => {
    const split = slot("alpha", 540, { targetCount: 200, accounts: { default: 190, ads: 10 } });
    const warnings = sendSafety([split]);
    expect(warnings.some((warning) => warning.line === "default")).toBe(true);
    expect(warnings.some((warning) => warning.line === "ads")).toBe(false);
  });

  it("reports a line that never goes quiet for long enough", () => {
    const long = slot("alpha", 0, { targetCount: 300, accounts: { default: 300 } });
    expect(ids([long])).toContain("line-continuous:default");
  });

  it("reports an overlap already saved, with the gap it leaves", () => {
    const warnings = sendSafety([
      slot("alpha", 540, { targetCount: 40, accounts: { default: 40 } }),
      slot("beta", 550, { targetCount: 40, accounts: { default: 40 } }),
    ]);
    const overlap = warnings.find((warning) => warning.id.startsWith("line-overlap:"));
    expect(overlap?.severity).toBe("danger");
    expect(overlap?.text).toMatch(/one message on the line about every \d+ s/);
  });

  it("does not report an overlap on a line neither run really uses", () => {
    const warnings = sendSafety([
      slot("alpha", 540, { targetCount: 42, accounts: { default: 40, ads: 2 } }),
      slot("beta", 550, { targetCount: 42, accounts: { default: 40, ads: 2 } }),
    ]);
    expect(warnings.filter((warning) => warning.id.startsWith("line-overlap:")).map((warning) => warning.line)).toEqual(["default"]);
  });

  it("tells a campaign colliding with its own next run apart from a rate problem", () => {
    const warnings = sendSafety([
      slot("alpha", 540, { entryId: "one" }),
      slot("alpha", 550, { entryId: "two" }),
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ id: "self-collision:alpha", severity: "caution" });
    expect(warnings[0].text).toContain("posts nothing at all");
  });

  it("finds a run that bleeds past midnight into the first of the day", () => {
    const warnings = sendSafety([slot("alpha", 1430), slot("beta", 5)]);
    expect(warnings.some((warning) => warning.id.startsWith("line-overlap:"))).toBe(true);
  });

  it("mentions caps being off and a campaign with one caption", () => {
    const slots = [slot("alpha", 540, { targetCount: 30, accounts: { default: 30 } }), slot("beta", 800)];
    const found = ids(slots, { capsEnabled: false, captionCounts: { alpha: 1, beta: 1 } });
    expect(found).toContain("caps-off");
    expect(found).toContain("one-caption:alpha");
    // beta has five groups, which is below the floor worth mentioning.
    expect(found).not.toContain("one-caption:beta");
  });

  it("puts the dangerous warnings first", () => {
    const warnings = sendSafety([
      slot("alpha", 540, { targetCount: 300, accounts: { default: 300 } }),
      slot("beta", 1000, { targetCount: 30, accounts: { ads: 30 } }),
    ], { capsEnabled: false });
    expect(warnings[0].severity).toBe("danger");
    expect(warnings[warnings.length - 1].severity).toBe("caution");
  });

  it("prints times through the clock it is given", () => {
    const warnings = sendSafety([slot("alpha", 540, { targetCount: 80, accounts: { default: 80 } })],
      { clock: () => "NOON" });
    expect(warnings.find((warning) => warning.id === "line-hour:default")?.text).toContain("NOON");
  });

  it("keeps its limits where they can be read", () => {
    expect(SEND_SAFETY_LIMITS.minEffectiveGapSeconds).toBe(20);
    expect(SEND_SAFETY_LIMITS.dailyDanger).toBeGreaterThan(SEND_SAFETY_LIMITS.dailyCaution);
    expect(SEND_SAFETY_LIMITS.hourlyDanger).toBeGreaterThan(SEND_SAFETY_LIMITS.hourlyCaution);
  });
});
