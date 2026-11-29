import { describe, expect, it } from "vitest";
import {
  AREAS, FULL_ACCESS, MAX_MEMBERS, PRESETS, READ_ACCESS, can, canManage, canManageMembers, headcount, memberOf,
  noWriteReason, parseAccess, parseMembers, presetOf,
} from "@/src/domains/workspace-access";

const OWNER = "owner-uid";

describe("a workspace registered before teammates", () => {
  it("is its owner alone, with full access", () => {
    const workspace = { ownerUid: OWNER };
    expect(memberOf(workspace, OWNER)).toEqual({ role: "owner", access: FULL_ACCESS });
    expect(memberOf(workspace, "someone-else")).toBeNull();
    expect(headcount(workspace)).toBe(1);
    for (const area of AREAS) expect(can(memberOf(workspace, OWNER), area, "write")).toBe(true);
  });

  it("reads an absent or malformed members map as nobody else", () => {
    expect(parseMembers(undefined, OWNER)).toEqual([]);
    expect(parseMembers(null, OWNER)).toEqual([]);
    expect(parseMembers(["x"], OWNER)).toEqual([]);
    expect(parseMembers("x", OWNER)).toEqual([]);
  });
});

describe("parseMembers", () => {
  it("never lets the map name, demote or replace the owner", () => {
    const members = parseMembers({ [OWNER]: { role: "member", access: READ_ACCESS, email: "o@x" } }, OWNER);
    expect(members).toEqual([]);
    expect(memberOf({ ownerUid: OWNER, members }, OWNER)?.role).toBe("owner");
  });

  it("reads anything unreadable as the lesser level", () => {
    expect(parseAccess({ campaigns: "write", groups: "WRITE", lines: true, schedule: "admin" })).toEqual({
      ...READ_ACCESS, campaigns: "write",
    });
    expect(parseAccess(undefined)).toEqual(READ_ACCESS);
    const [member] = parseMembers({ bob: { role: "superuser", access: { settings: "write" }, email: "b@x" } }, OWNER);
    expect(member.role).toBe("member");
    expect(member.access).toEqual({ ...READ_ACCESS, settings: "write" });
  });

  it("gives an admin full access whatever is stored", () => {
    const [admin] = parseMembers({ ann: { role: "admin", access: READ_ACCESS, email: "a@x" } }, OWNER);
    expect(admin.access).toEqual(FULL_ACCESS);
  });

  it("drops entries that are not objects or have unusable uids", () => {
    expect(parseMembers({ "": {}, "bad uid": {}, fine: "x", ok: { email: "ok@x" } }, OWNER).map((m) => m.uid)).toEqual(["ok"]);
  });

  it("orders by join date", () => {
    const date = (value: unknown) => (typeof value === "string" ? value : null);
    const members = parseMembers({
      late: { joinedAt: "2026-02-01T00:00:00.000Z" }, early: { joinedAt: "2026-01-01T00:00:00.000Z" },
    }, OWNER, date);
    expect(members.map((m) => m.uid)).toEqual(["early", "late"]);
  });
});

describe("can", () => {
  const workspace = {
    ownerUid: OWNER,
    members: parseMembers({
      viewer: { role: "member", access: READ_ACCESS },
      editor: { role: "member", access: PRESETS.editor.access },
      admin: { role: "admin" },
    }, OWNER),
  };

  it("lets every member read every area", () => {
    for (const uid of ["viewer", "editor", "admin"]) {
      for (const area of AREAS) expect(can(memberOf(workspace, uid), area, "read")).toBe(true);
    }
  });

  it("writes only where the member was given write", () => {
    expect(can(memberOf(workspace, "viewer"), "campaigns")).toBe(false);
    expect(can(memberOf(workspace, "editor"), "campaigns")).toBe(true);
    expect(can(memberOf(workspace, "editor"), "schedule")).toBe(true);
    expect(can(memberOf(workspace, "editor"), "lines")).toBe(true);
    expect(can(memberOf(workspace, "editor"), "settings")).toBe(false);
    expect(can(memberOf(workspace, "admin"), "settings")).toBe(true);
  });

  it("refuses a stranger everything", () => {
    expect(can(memberOf(workspace, "stranger"), "campaigns", "read")).toBe(false);
  });
});

describe("managing people", () => {
  it("is for the owner and admins", () => {
    expect(canManageMembers({ role: "owner" })).toBe(true);
    expect(canManageMembers({ role: "admin" })).toBe(true);
    expect(canManageMembers({ role: "member" })).toBe(false);
    expect(canManageMembers(null)).toBe(false);
  });

  it("lets only the owner manage admins, and nobody the owner", () => {
    expect(canManage({ role: "owner" }, { role: "admin" })).toBe(true);
    expect(canManage({ role: "owner" }, { role: "member" })).toBe(true);
    expect(canManage({ role: "admin" }, { role: "member" })).toBe(true);
    expect(canManage({ role: "admin" }, { role: "admin" })).toBe(false);
    expect(canManage({ role: "admin" }, { role: "owner" })).toBe(false);
    expect(canManage({ role: "member" }, { role: "member" })).toBe(false);
  });
});

it("names presets and caps people at five", () => {
  expect(MAX_MEMBERS).toBe(5);
  expect(presetOf(READ_ACCESS)).toBe("viewer");
  expect(presetOf(FULL_ACCESS)).toBe("full");
  expect(presetOf(PRESETS.editor.access)).toBe("editor");
  expect(presetOf({ ...READ_ACCESS, groups: "write" })).toBeNull();
  expect(noWriteReason("campaigns")).toMatch(/view campaigns but not change/);
});
