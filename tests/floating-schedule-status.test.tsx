// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FloatingScheduleStatus } from "@/app/schedule/_components/floating-schedule-status";
import { SummaryWarningCard } from "@/app/_components/summary-warning";
import type { StackCard } from "@/app/_components/card-stack";

afterEach(cleanup);
const card = (key: string, priority: number, text = `${key} details`): StackCard => ({ key, name: key, priority,
  render: pager => <SummaryWarningCard heading={key} rows={[text, `${key} more details`]} pager={pager}
    footer={<a href="/channels">Reconnect {key}</a>} /> });
const front = () => document.querySelector<HTMLElement>('.card-stack-item[data-depth="0"]')!;
const expand = () => fireEvent.click(within(front()).getByText("Show all 2 warnings").closest("summary")!);

describe("floating schedule statuses", () => {
  it("hides the deck when no status needs attention", () => {
    const view = render(<FloatingScheduleStatus cards={[]} />);
    expect(view.container.innerHTML).toBe("");
  });

  it("preserves selection and expansion through polls and lower-priority arrivals", () => {
    const view = render(<FloatingScheduleStatus cards={[card("lines", 60), card("safety", 60)]} />);
    fireEvent.click(screen.getByRole("button", { name: "Next status" }));
    expand();
    view.rerender(<FloatingScheduleStatus cards={[card("lines", 60), card("safety", 60, "Updated warning"), card("saved", 20)]} />);
    expect(front().textContent).toContain("Updated warning");
    expect(front().querySelector("details")!.open).toBe(true);
    expect(within(front()).getByRole("link", { name: "Reconnect safety" })).toBeDefined();
  });

  it("surfaces higher-priority arrivals, collapses, and restores focus", () => {
    const view = render(<FloatingScheduleStatus cards={[card("lines", 60), card("saved", 20)]} />);
    fireEvent.click(screen.getByRole("button", { name: "Next status" }));
    expand();
    within(front()).getByRole("link").focus();
    view.rerender(<FloatingScheduleStatus cards={[card("save-error", 100), card("lines", 60), card("saved", 20)]} />);
    expect(front().textContent).toContain("save-error");
    expect(front().querySelector("details")!.open).toBe(false);
    expect(front().contains(document.activeElement)).toBe(true);
    expect(document.querySelectorAll("details[open]")).toHaveLength(0);
  });

  it("collapses on paging and keeps background content inert", () => {
    render(<FloatingScheduleStatus cards={[card("lines", 60), card("safety", 60)]} />);
    expand();
    fireEvent.keyDown(screen.getByRole("button", { name: "Next status" }), { key: "ArrowRight" });
    expect(front().textContent).toContain("safety");
    expect(document.querySelectorAll("details[open]")).toHaveLength(0);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next status" }));
    expect(document.querySelector('.card-stack-item[aria-hidden="true"] .card-stack-face')!.hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous status" }));
    expect(front().querySelector("details")!.open).toBe(false);
  });

  it("shows complete details and actions, and Escape returns focus to the toggle", () => {
    render(<FloatingScheduleStatus cards={[card("lines", 60)]} />);
    expand();
    const details = screen.getByRole("region", { name: "All warnings" });
    expect(details.textContent).toContain("lines more details");
    expect(within(details).getByRole("link", { name: "Reconnect lines" })).toBeDefined();
    details.focus();
    fireEvent.keyDown(details, { key: "Escape" });
    expect(front().querySelector("details")!.open).toBe(false);
    expect(document.activeElement?.tagName).toBe("SUMMARY");
  });
});
