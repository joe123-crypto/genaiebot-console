import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOperator } from "@/src/lib/auth";
import { getWorkspace, type Workspace } from "@/src/lib/workspace";
import { mayWrite, readOnlyNotice, sidebarMeta } from "@/src/lib/workspace-view";
import { PRESETS, READ_ACCESS } from "@/src/domains/workspace-access";

const SOLO: Workspace = { id: "w-solo0001", name: "Solo", ownerUid: "test-operator", bot: null, onboarding: "done" };
const member = (access = READ_ACCESS, role: "member" | "admin" = "member"): Workspace => ({
  ...SOLO, ownerUid: "uid-owner",
  members: [{ uid: "test-operator", email: "operator@example.com", name: "Op", role, access, joinedAt: null }],
});

beforeEach(() => { vi.mocked(getWorkspace).mockResolvedValue(SOLO); });

describe("what a page offers", () => {
  it("is everything for someone alone in their workspace, with their email as before", async () => {
    expect(await mayWrite("settings")).toBe(true);
    expect(await readOnlyNotice("settings")).toBeNull();
    expect(await sidebarMeta("operator@example.com")).toBe("operator@example.com");
  });

  it("is reading only for a viewer, with a sentence saying so", async () => {
    vi.mocked(getWorkspace).mockResolvedValue(member());
    expect(await mayWrite("campaigns")).toBe(false);
    expect(await readOnlyNotice("campaigns")).toMatch(/view campaigns but not change them/);
    expect(await sidebarMeta("operator@example.com")).toBe("Member · operator@example.com");
  });

  it("follows the areas an editor was given", async () => {
    vi.mocked(getWorkspace).mockResolvedValue(member(PRESETS.editor.access));
    expect(await mayWrite("schedule")).toBe(true);
    expect(await mayWrite("customerBot")).toBe(false);
  });

  it("names the owner and admins in a shared workspace", async () => {
    vi.mocked(getWorkspace).mockResolvedValue(member(READ_ACCESS, "admin"));
    expect(await sidebarMeta("operator@example.com")).toBe("Admin · operator@example.com");
    expect(await mayWrite("settings")).toBe(true);
    const shared = { ...member(), ownerUid: "test-operator", members: [{ ...member().members![0], uid: "other" }] };
    expect(await sidebarMeta("operator@example.com", shared)).toBe("Owner · operator@example.com");
  });

  it("offers nothing to someone signed out", async () => {
    vi.mocked(getOperator).mockResolvedValueOnce(null);
    expect(await mayWrite("campaigns")).toBe(false);
  });
});
