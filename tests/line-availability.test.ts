import { describe, expect, it } from "vitest";
import {
  LINE_UNKNOWN,
  groupLine,
  lineAvailabilities,
  lineAvailability,
  lineIds,
  lineNote,
  lineReason,
  lineStopped,
  lineWithheld,
  stoppedLines,
  withheldCount,
  type LineStanding,
} from "@/src/domains/line-availability";
import type { WhatsAppAccount } from "@/src/lib/account-types";

function account(overrides: Partial<WhatsAppAccount> & Pick<WhatsAppAccount, "id">): WhatsAppAccount {
  return {
    number: "+263700000000",
    enabled: true,
    linked: true,
    running: true,
    connected: true,
    repliesEnabled: false,
    startBlockedReason: null,
    hasError: false,
    pairingSessionId: null,
    ...overrides,
  };
}

const payload = (accounts: WhatsAppAccount[]) => ({ observedAt: "2026-12-01T06:00:00.000Z", accounts });

/**
 * The seven arms, with the labels and tones the Lines page printed before this
 * module existed. They are asserted literally rather than derived: the whole
 * value of moving the rule out of `account-manager.tsx` is that the page still
 * says exactly what it said, and a paraphrase here would prove nothing.
 */
describe("what the gateway's answer means", () => {
  const arms: [string, Partial<WhatsAppAccount>, string, string, LineStanding][] = [
    ["a connected line", {}, "Connected", "pill-success", "posting"],
    ["one with no saved login", { linked: false }, "Unlinked", "pill-warning", "unlinked"],
    ["a paused one", { enabled: false, running: false, connected: false }, "Paused", "pill-warning", "paused"],
    ["one still stopping", { enabled: false, running: true, connected: true }, "Pausing…", "pill-warning", "paused"],
    ["one the gateway cannot read", { connected: null }, "Status unavailable", "", "unknown"],
    ["one whose worker is retrying", { connected: false }, "Connecting", "pill-warning", "connecting"],
    ["one that is down", { connected: false, running: false }, "Disconnected", "pill-warning", "offline"],
  ];

  for (const [name, fields, label, tone, standing] of arms) {
    it(`calls ${name} ${label}`, () => {
      expect(lineAvailability(account({ id: "default", ...fields }))).toEqual({ label, tone, standing });
    });
  }

  it("asks about the pause before the socket, so a pause never reads as a fault", () => {
    // A paused line reports connected: false as well. In the other order every
    // pause on the Lines page would have said Disconnected.
    const paused = lineAvailability(account({ id: "ads", enabled: false, running: false, connected: false }));
    expect(paused.standing).toBe("paused");
    expect(lineWithheld(paused)).toBe(false);
  });

  it("says nothing at all when it has nothing to go on", () => {
    expect(lineAvailability(undefined)).toEqual(LINE_UNKNOWN);
    expect(lineAvailability(account({ id: "default" }), true)).toEqual(LINE_UNKNOWN);
  });
});

/** Two axes, because "not posting" and "do not offer this" are different
 *  questions and the console answers them in different places. */
describe("what another screen may conclude", () => {
  const standing = (fields: Partial<WhatsAppAccount>) => lineAvailability(account({ id: "x", ...fields }));

  it("holds back a fault and only marks a pause", () => {
    const paused = standing({ enabled: false, running: false, connected: false });
    expect([lineStopped(paused), lineWithheld(paused)]).toEqual([true, false]);

    for (const fields of [{ connected: false }, { connected: false, running: false }, { linked: false }]) {
      const broken = standing(fields);
      expect([lineStopped(broken), lineWithheld(broken)]).toEqual([true, true]);
    }
  });

  it("concludes nothing from a connected line or an unreadable one", () => {
    for (const line of [standing({}), LINE_UNKNOWN]) {
      expect([lineStopped(line), lineWithheld(line)]).toEqual([false, false]);
      expect(lineReason("ads", line)).toBeNull();
      expect(lineNote(line)).toBeNull();
    }
  });

  it("names the line and the fix in its reason", () => {
    expect(lineReason("ads", standing({ enabled: false, running: false, connected: false })))
      .toBe("ads is paused, so nothing posts from it. Start it on WhatsApp lines.");
    expect(lineReason("ads", standing({ connected: false, running: false })))
      .toBe("ads is disconnected, so nothing posts from it. Check its recovery status on WhatsApp lines.");
    expect(lineNote(standing({ connected: false, running: false }))).toBe("line disconnected");
    expect(lineNote(standing({ enabled: false, running: true, connected: true }))).toBe("line pausing");
  });
});

describe("joining the gateway's lines to a group's own", () => {
  it("keeps every line the gateway named", () => {
    const map = lineAvailabilities(payload([account({ id: "default" }), account({ id: "ads", enabled: false, running: false, connected: false })]));
    expect(map.readable).toBe(true);
    expect(map.observedAt).toBe("2026-12-01T06:00:00.000Z");
    expect(groupLine(map, "default").standing).toBe("posting");
    expect(groupLine(map, "ads").standing).toBe("paused");
  });

  it("concludes nothing about a line nobody reported", () => {
    const map = lineAvailabilities(payload([account({ id: "default" })]));
    expect(groupLine(map, "spare")).toEqual(LINE_UNKNOWN);
    // A group pointing at a prototype key must miss, not find a function.
    expect(groupLine(map, "toString")).toEqual(LINE_UNKNOWN);
  });

  it("concludes nothing about a line the bot has configured but the gateway has not mentioned", () => {
    const map = lineAvailabilities(payload([account({ id: "default" })]), [{ id: "default" }, { id: "ads" }]);
    expect(groupLine(map, "ads")).toEqual(LINE_UNKNOWN);
    expect(lineIds(map, [{ id: "default" }, { id: "ads" }])).toEqual(["default", "ads"]);
  });

  it("drops the default a gateway invents for a workspace with no lines", () => {
    // Calling that a disconnection would hide every group in a workspace that
    // has simply never linked a number.
    const phantom = account({ id: "default", configured: false, linked: false, number: null, enabled: false, running: false, connected: false });
    const map = lineAvailabilities(payload([phantom]), []);
    expect(groupLine(map, "default")).toEqual(LINE_UNKNOWN);
    expect(lineStopped(groupLine(map, "default"))).toBe(false);
    expect(stoppedLines(map)).toEqual([]);
  });

  it("reads nothing as nothing, never as a line being down", () => {
    for (const value of [null, undefined, {}, { observedAt: "now" }, { accounts: "no" } as never]) {
      const map = lineAvailabilities(value);
      expect(map.readable).toBe(false);
      expect(groupLine(map, "default")).toEqual(LINE_UNKNOWN);
      expect(stoppedLines(map)).toEqual([]);
    }
  });
});

describe("what to say above a list", () => {
  const map = lineAvailabilities(payload([
    account({ id: "default" }),
    account({ id: "ads", enabled: false, running: false, connected: false }),
    account({ id: "spare", connected: false, running: false }),
  ]));

  it("counts each stopped line's groups from the lines view, not the rows on screen", () => {
    expect(stoppedLines(map, [{ id: "ads", groupCount: 132 }, { id: "default", groupCount: 180 }])).toEqual([
      { id: "ads", line: expect.objectContaining({ standing: "paused" }), groupCount: 132 },
      { id: "spare", line: expect.objectContaining({ standing: "offline" }), groupCount: null },
    ]);
  });

  it("counts only the loaded rows a fault is holding back", () => {
    const rows = [{ account: "default" }, { account: "ads" }, { account: "spare" }, { account: "spare" }];
    expect(withheldCount(rows, map)).toBe(2);
    expect(withheldCount(rows, null)).toBe(0);
  });
});
