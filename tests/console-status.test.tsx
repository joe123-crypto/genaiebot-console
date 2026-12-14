// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConsoleStatusCards, ConsoleStatusOutlet, ConsoleStatusProvider, PageNotice } from "@/app/_components/console-status";
import { SummaryWarningCard } from "@/app/_components/summary-warning";
import type { ReactNode } from "react";

vi.mock("@/app/_components/live-batch", () => ({ enableLiveBatch: vi.fn() }));
afterEach(cleanup);
const Frame = ({ children }: { children: ReactNode }) => <ConsoleStatusProvider>{children}<ConsoleStatusOutlet /></ConsoleStatusProvider>;
const front = () => document.querySelector<HTMLElement>('.card-stack-item[data-depth="0"]')!;

it("updates notices in place, preserves paging through updates, and cleans up on navigation", () => {
  const page = (text: string, second = true) => <Frame>
    <h1>Groups</h1><PageNotice heading="Connection issue">{text}</PageNotice>
    {second ? <PageNotice heading="Cleanup pending">Pending cleanup</PageNotice> : null}
  </Frame>;
  const view = render(page("Original warning"));
  fireEvent.click(screen.getByRole("button", { name: "Next status" }));
  fireEvent.click(screen.getByLabelText("Expand Cleanup pending"));
  view.rerender(page("Updated warning"));
  expect(front().textContent).toContain("Cleanup pending");
  expect(front().querySelector("details")?.open).toBe(true);
  view.rerender(page("Updated warning", false));
  expect(document.querySelectorAll(".card-stack-item")).toHaveLength(1);
  expect(front().textContent).toContain("Updated warning");
  view.rerender(<Frame><h1>Members</h1></Frame>);
  expect(document.querySelector(".floating-console-status")).toBeNull();
});

it("merges schedule cards, global diagnostics and page notices into one priority-ordered deck", () => {
  const view = render(<Frame>
    <ConsoleStatusCards cards={[{ key: "lines", name: "Lines", priority: 60, render: pager => <SummaryWarningCard heading="Lines" rows={["Disconnected"]} pager={pager} /> }]} />
    <PageNotice heading="Diagnostics" priority={70}>Bot needs attention.</PageNotice>
    <PageNotice heading="Save failed" tone="error">Retry the save.</PageNotice>
  </Frame>);
  expect(view.container.querySelectorAll(".floating-console-status")).toHaveLength(1);
  expect(front().textContent).toContain("Save failed");
  fireEvent.click(screen.getByRole("button", { name: "Next status" }));
  expect(front().textContent).toContain("Diagnostics");
  fireEvent.click(screen.getByRole("button", { name: "Next status" }));
  expect(front().textContent).toContain("Lines");
});

it("keeps actions out of the preview and supports their callbacks", () => {
  const dismiss = vi.fn();
  render(<Frame><PageNotice heading="Reconnect" actions={<button onClick={dismiss}>Retry connection</button>}>Connection failed.</PageNotice></Frame>);
  expect(screen.queryByRole("button", { name: "Retry connection" })).toBeNull();
  fireEvent.click(screen.getByLabelText("Expand Reconnect"));
  fireEvent.click(screen.getByRole("button", { name: "Retry connection" }));
  expect(dismiss).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByRole("region", { name: "All warnings" }), { key: "Escape" });
  expect(document.activeElement).toBe(screen.getByLabelText("Expand Reconnect"));
});

it("does not collide when separate publishers use the same local card ID", () => {
  render(<Frame><PageNotice id="error" heading="Facebook">Facebook failed.</PageNotice><PageNotice id="error" heading="Telegram">Telegram failed.</PageNotice></Frame>);
  expect(document.querySelectorAll(".card-stack-item")).toHaveLength(2);
  expect(within(front()).getByText("Facebook")).toBeDefined();
});

it("uses updated actions without collapsing a card, then removes a dismissed notice", () => {
  const first = vi.fn(), latest = vi.fn();
  function Dismissible({ onRetry }: { onRetry: () => void }) {
    const [visible, setVisible] = useState(true);
    return visible ? <PageNotice heading="Action needed" actions={<><button onClick={onRetry}>Retry</button><button onClick={() => setVisible(false)}>Dismiss</button></>}>Please retry.</PageNotice> : null;
  }
  const view = render(<Frame><Dismissible onRetry={first} /></Frame>);
  fireEvent.click(screen.getByLabelText("Expand Action needed"));
  view.rerender(<Frame><Dismissible onRetry={latest} /></Frame>);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(latest).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(view.container.querySelector(".floating-console-status")).toBeNull();
});
