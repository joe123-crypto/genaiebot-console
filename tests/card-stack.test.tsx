// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { CardStack } from "@/app/_components/card-stack";
import type { StackCard } from "@/app/_components/card-stack";

afterEach(cleanup);

const card = (key: string): StackCard => ({ key, name: `${key} card`,
  render: (pager: ReactNode) => <div className="banner"><span>{key} says</span>{pager}</div> });
const items = () => [...document.querySelectorAll<HTMLElement>(".card-stack-item")];
const front = () => items().find((item) => item.dataset.depth === "0")!.textContent;
const depths = () => items().map((item) => item.dataset.depth);

describe("the warning stack", () => {
  it("puts the first card in front and the rest behind, in order", () => {
    render(<CardStack label="Warnings" cards={[card("lines"), card("overlaps"), card("sync")]} />);
    expect(front()).toContain("lines says");
    expect(depths()).toEqual(["0", "1", "2"]);
    expect(screen.getByText("1 of 3")).toBeDefined();
  });

  it("hides the cards behind from assistive tech and makes their faces inert", () => {
    render(<CardStack label="Warnings" cards={[card("lines"), card("overlaps")]} />);
    const [top, back] = items();
    expect(top.getAttribute("aria-hidden")).toBeNull();
    expect(back.getAttribute("aria-hidden")).toBe("true");
    expect(back.querySelector(".card-stack-face")!.hasAttribute("inert")).toBe(true);
    // Only the card in front carries the pager.
    expect(back.querySelector(".card-stack-pager")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Next warning" })).toHaveLength(1);
  });

  it("pages round in both directions", () => {
    render(<CardStack label="Warnings" cards={[card("lines"), card("overlaps"), card("sync")]} />);
    fireEvent.click(screen.getByRole("button", { name: "Next warning" }));
    expect(front()).toContain("overlaps says");
    expect(depths()).toEqual(["2", "0", "1"]);
    fireEvent.click(screen.getByRole("button", { name: "Next warning" }));
    fireEvent.click(screen.getByRole("button", { name: "Next warning" }));
    expect(front()).toContain("lines says");
    fireEvent.click(screen.getByRole("button", { name: "Previous warning" }));
    expect(front()).toContain("sync says");
    expect(screen.getByText("3 of 3")).toBeDefined();
    expect(screen.getByText("Warning 3 of 3: sync card")).toBeDefined();
  });

  it("keeps focus on the pager as it moves to the next card", () => {
    render(<CardStack label="Warnings" cards={[card("lines"), card("overlaps")]} />);
    const next = screen.getByRole("button", { name: "Next warning" });
    next.focus();
    fireEvent.click(next);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Next warning" }));
    expect(document.activeElement).not.toBe(next);
  });

  it("pages with the arrow keys from the pager", () => {
    render(<CardStack label="Warnings" cards={[card("lines"), card("overlaps")]} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Next warning" }), { key: "ArrowRight" });
    expect(front()).toContain("overlaps says");
    fireEvent.keyDown(screen.getByRole("button", { name: "Next warning" }), { key: "ArrowLeft" });
    expect(front()).toContain("lines says");
  });

  it("brings a card forward when its edge is clicked", () => {
    render(<CardStack label="Warnings" cards={[card("lines"), card("overlaps")]} />);
    fireEvent.click(items()[1]);
    expect(front()).toContain("overlaps says");
    // Clicking the card in front does nothing.
    fireEvent.click(items()[1]);
    expect(front()).toContain("overlaps says");
  });

  it("holds the reader's choice through a poll, and goes back to the top when the cards change", () => {
    const view = render(<CardStack label="Warnings" cards={[card("lines"), card("overlaps")]} />);
    fireEvent.click(screen.getByRole("button", { name: "Next warning" }));
    view.rerender(<CardStack label="Warnings" cards={[card("lines"), card("overlaps")]} />);
    expect(front()).toContain("overlaps says");
    view.rerender(<CardStack label="Warnings" cards={[card("sync"), card("lines"), card("overlaps")]} />);
    expect(front()).toContain("sync says");
  });

  it("shows a lone card as it is, with no pager or edges", () => {
    render(<CardStack label="Warnings" cards={[card("overlaps")]} />);
    expect(front()).toContain("overlaps says");
    expect(screen.queryByRole("button", { name: "Next warning" })).toBeNull();
    expect(document.querySelector(".card-stack")!.hasAttribute("data-edges")).toBe(false);
  });

  it("renders nothing without cards", () => {
    const view = render(<CardStack label="Warnings" cards={[]} />);
    expect(view.container.innerHTML).toBe("");
  });
});
