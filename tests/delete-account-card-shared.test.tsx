// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DeleteAccountCard } from "@/app/_components/delete-account-card";

afterEach(cleanup);

describe("what deleting an account says once a workspace is shared", () => {
  it("tells a member the workspace stays, and names the one of theirs that goes", () => {
    render(<DeleteAccountCard email="b@x" bot="removed" shared={{ role: "member", others: 1, workspaceName: "Shop",
      leftBehind: { name: "Bob's", bot: "none" } }} />);
    expect(screen.getByText(/takes you out of Shop, which stays as it is/)).toBeTruthy();
    expect(screen.getByText("Your own workspace, Bob's, and everything in it")).toBeTruthy();
    // The shared workspace's bot is not theirs to lose.
    expect(screen.queryByText(/Your bot, and the WhatsApp connection/)).toBeNull();
  });

  it("warns an owner that the people in it lose it too", () => {
    render(<DeleteAccountCard email="a@x" bot="removed" shared={{ role: "owner", others: 2, workspaceName: "Shop", leftBehind: null }} />);
    expect(screen.getByText(/2 other people use this workspace, and lose it too/)).toBeTruthy();
    expect(screen.getByText("Your bot, and the WhatsApp connection it holds")).toBeTruthy();
  });

  it("reads as before for someone alone in their workspace", () => {
    render(<DeleteAccountCard email="a@x" bot="none" />);
    expect(screen.getByText("The workspace itself")).toBeTruthy();
    expect(screen.queryByText(/lose it too/)).toBeNull();
  });
});
