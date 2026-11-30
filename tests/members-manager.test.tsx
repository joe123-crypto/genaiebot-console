// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/members/actions", () => ({
  createInviteAction: vi.fn(), leaveWorkspaceAction: vi.fn(), removeMemberAction: vi.fn(), revokeInviteAction: vi.fn(),
  setMemberAccessAction: vi.fn(), setMemberRoleAction: vi.fn(), transferOwnershipAction: vi.fn(),
}));

import { MembersManager } from "@/app/members/_components/members-manager";
import { PRESETS, READ_ACCESS } from "@/src/domains/workspace-access";
import type { Person } from "@/src/lib/workspace-members";

afterEach(cleanup);

const PEOPLE: Person[] = [
  { uid: "o", name: "Olive Owner", email: "o@x", role: "owner", access: PRESETS.full.access, joinedAt: null },
  { uid: "a", name: "Ada Admin", email: "a@x", role: "admin", access: PRESETS.full.access, joinedAt: null },
  { uid: "m", name: "Max Member", email: "m@x", role: "member", access: READ_ACCESS, joinedAt: null },
];
const view = (self: string, role: Person["role"]) =>
  render(<MembersManager self={self} viewerRole={role} workspaceName="Shop" people={PEOPLE} invites={[]} />);
const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;

describe("the members screen", () => {
  it("shows a member who is in the workspace and what everyone can change, and lets them only leave", () => {
    view("m", "member");
    expect(screen.getByText("People (3 of 5)")).toBeTruthy();
    expect(within(row("Max Member (you)")).getByText("View only")).toBeTruthy();
    expect(screen.queryByText("Invite someone")).toBeNull();
    expect(screen.queryAllByRole("button", { name: /Remove|Make admin|Make owner/ })).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Leave" })).toBeTruthy();
  });

  it("lets an admin invite and manage members, but not the owner or other admins", () => {
    view("a", "admin");
    expect(screen.getByText("Invite someone")).toBeTruthy();
    expect(screen.queryByLabelText("Role")).toBeNull();
    expect(within(row("Max Member")).getByRole("button", { name: /Remove/ })).toBeTruthy();
    expect(within(row("Olive Owner")).queryByRole("button")).toBeNull();
    expect(within(row("Ada Admin (you)")).queryByRole("button")).toBeNull();
    expect(screen.queryByRole("button", { name: "Make owner" })).toBeNull();
  });

  it("gives the owner roles and the hand-over, and no way to leave", () => {
    view("o", "owner");
    expect(within(row("Ada Admin")).getByRole("button", { name: "Make member" })).toBeTruthy();
    expect(within(row("Max Member")).getByRole("button", { name: "Make admin" })).toBeTruthy();
    expect(within(row("Max Member")).getByRole("button", { name: "Make owner" })).toBeTruthy();
    expect(screen.getByLabelText("Role")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
  });

  it("stops offering links once every seat is taken", () => {
    const five = [...PEOPLE, { ...PEOPLE[2], uid: "n", name: "Nia" }, { ...PEOPLE[2], uid: "p", name: "Pat" }];
    render(<MembersManager self="o" viewerRole="owner" workspaceName="Shop" people={five} invites={[]} />);
    expect((screen.getByRole("button", { name: /Create invite link/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
