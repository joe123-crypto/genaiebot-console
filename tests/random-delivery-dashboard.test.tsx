// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { RandomDeliveryDashboard } from "@/app/schedule/_components/random-delivery-dashboard";
import { randomDelivery } from "./random-delivery-fixture";

afterEach(cleanup);
const totals = () => within(screen.getByLabelText("Delivery totals"));
const metric = (label: string) => totals().getByText(label).parentElement!.querySelector("dd")!.textContent;

it("shows normalized totals, including zeros and approval without duplication", () => {
  render(<RandomDeliveryDashboard delivery={{ ...randomDelivery, counts: { pending: 2, claimed: 3, queued: 4, uncertain: 1, pendingApproval: 7 } }} summary={<p>Workspace statistics</p>} />);
  expect(metric("Confirmed")).toBe("0");
  expect(metric("Pending")).toBe("5");
  expect(metric("Deferred")).toBe("0");
  expect(metric("Uncertain")).toBe("5");
  expect(metric("Failed")).toBe("0");
  expect(metric("Awaiting approval")).toBe("7");
  expect(totals().getAllByText("Awaiting approval")).toHaveLength(1);
  expect(screen.getByText("Workspace statistics")).toBeTruthy();
});

it("normalizes row counts and only adds the approval column when needed", () => {
  render(<RandomDeliveryDashboard delivery={{ ...randomDelivery, counts: {}, byCampaign: { demo: { pending: 1, claimed: 2, queued: 5, uncertain: 3 } }, byAccount: { "whatsapp:default": { pendingApproval: 2 } } }} summary={null} />);
  expect(screen.queryByRole("columnheader", { name: "Awaiting approval" })).toBeNull();
  expect(within(screen.getByRole("rowheader", { name: "demo" }).parentElement!).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["0", "3", "0", "8", "0"]);
  fireEvent.click(screen.getByRole("tab", { name: "Accounts" }));
  expect(screen.getByRole("rowheader", { name: "WhatsApp · default" })).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "Awaiting approval" })).toBeTruthy();
  expect(totals().queryByText("Awaiting approval")).toBeNull();
});

it("supports tab keyboard navigation and preserves the selection across updates", () => {
  const { rerender } = render(<RandomDeliveryDashboard delivery={randomDelivery} summary={null} />);
  const campaigns = screen.getByRole("tab", { name: "Campaigns" });
  const platforms = screen.getByRole("tab", { name: "Platforms" });
  const accounts = screen.getByRole("tab", { name: "Accounts" });
  expect(campaigns.getAttribute("aria-selected")).toBe("true");
  expect(platforms.tabIndex).toBe(-1);
  expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  fireEvent.keyDown(campaigns, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(accounts);
  expect(accounts.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(accounts, { key: "ArrowRight" });
  expect(document.activeElement).toBe(campaigns);
  fireEvent.keyDown(campaigns, { key: "End" });
  expect(document.activeElement).toBe(accounts);
  fireEvent.keyDown(accounts, { key: "Home" });
  expect(document.activeElement).toBe(campaigns);
  fireEvent.keyDown(campaigns, { key: "ArrowRight" });
  expect(document.activeElement).toBe(platforms);
  expect(screen.getByRole("tabpanel").id).toBe(platforms.getAttribute("aria-controls"));
  rerender(<RandomDeliveryDashboard delivery={{ ...randomDelivery, byPlatform: { facebook: { confirmed: 42 } } }} summary={null} />);
  expect(platforms.getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("rowheader", { name: "Facebook" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "42" })).toBeTruthy();
  expect(screen.queryByRole("rowheader", { name: "demo" })).toBeNull();
});

it("shows empty breakdowns and keeps mode feedback visible with details on demand", () => {
  render(<RandomDeliveryDashboard delivery={{ ...randomDelivery, status: "pending", nextDispatchAt: null, byCampaign: {}, byPlatform: {}, byAccount: {} }} summary={null} />);
  expect(screen.getByRole("status").textContent).toContain("being applied");
  expect(screen.queryByText(/Next dispatch estimate/)).toBeNull();
  for (const label of ["Campaigns", "Platforms", "Accounts"]) {
    fireEvent.click(screen.getByRole("tab", { name: label }));
    expect(screen.getByText(`No delivery activity for ${label.toLowerCase()} yet.`)).toBeTruthy();
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "More about Random delivery" }));
  expect(screen.getByRole("dialog").textContent).toContain("30 minutes");
  expect(screen.getByRole("dialog").textContent).toContain("deferred at 22:00");
});

it("shows the next dispatch estimate using the delivery timezone", () => {
  const { container } = render(<RandomDeliveryDashboard delivery={randomDelivery} summary={null} />);
  expect(screen.getByText(/Next dispatch estimate/)).toBeTruthy();
  expect(container.querySelector("time")?.getAttribute("datetime")).toBe(randomDelivery.nextDispatchAt);
  expect(container.querySelector("time")?.textContent).toContain("12:30");
});
