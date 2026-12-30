// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { randomDelivery, randomWrites, workloadDelivery, workloadWrites } from "./random-delivery-fixture";
import { canRandomDelivery, canBalanceDelivery } from "@/src/lib/write-capabilities";
import { RandomDeliveryForm } from "@/app/settings/_components/random-delivery-form";
import { RandomDeliveryStatus } from "@/app/_components/random-delivery-status";
import { EntryTimeline } from "@/app/schedule/_components/entry-timeline";
const mocks = vi.hoisted(() => ({ save: vi.fn(), refresh: vi.fn() }));
vi.mock("@/app/settings/actions", () => ({ saveRandomDeliveryAction: mocks.save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/app/schedule/actions", () => ({ saveScheduleAction: vi.fn(), saveScheduleEntriesAction: vi.fn() }));
beforeEach(() => { vi.clearAllMocks(); mocks.save.mockResolvedValue({ ok: true }); });
afterEach(cleanup);
it("requires writable live configuration and support for all platforms", () => {
  expect(canRandomDelivery(true, randomWrites).allowed).toBe(true);
  for (const writes of [undefined, { ...randomWrites, affectsProduction: false }, { ...randomWrites, randomDelivery: undefined },
    { ...randomWrites, fields: {} }, { ...randomWrites, enabled: false },
    { ...randomWrites, randomDelivery: { version: 1 as const, edit: true, channels: ["whatsapp"] } }]) {
    expect(canRandomDelivery(true, writes).allowed).toBe(false);
  }
  expect(canRandomDelivery(false, randomWrites).allowed).toBe(false);
});
it("saves a mode switch with a revision and explains the fixed sending clock", async () => {
  render(<RandomDeliveryForm delivery={{ ...randomDelivery, enabled: false, effectiveMode: "fixed" }} gate={{ allowed: true }} />);
  expect(screen.getByText(/05:00–22:00 Africa\/Harare/)).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Random delivery" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save random delivery" })));
  expect(mocks.save).toHaveBeenCalledWith(true, randomDelivery.revision);
  expect(mocks.refresh).toHaveBeenCalled();
});
it("keeps the draft after a refused or uncertain save", async () => {
  mocks.save.mockResolvedValue({ ok: false, detail: "Settings changed. Refresh." });
  render(<RandomDeliveryForm delivery={{ ...randomDelivery, enabled: false }} gate={{ allowed: true }} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Random delivery" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save random delivery" })));
  expect((screen.getByRole("checkbox", { name: "Random delivery" }) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain("Settings changed");
});
it("reports channel/account outcomes and transitions without a fixed-run claim", () => {
  render(<RandomDeliveryStatus delivery={{ ...randomDelivery, status: "pending" }} breakdown />);
  expect(screen.getByText(/3 confirmed · 4 pending · 1 deferred · 1 uncertain/)).toBeTruthy();
  expect(screen.getByText(/whatsapp:default/)).toBeTruthy();
  expect(screen.getByText(/being applied/)).toBeTruthy();
});
it("disables time changes while retaining recurrence actions", () => {
  render(<EntryTimeline randomDelivery slots={[{ slug: "demo", name: "Demo", minutes: 545, time: "09:05", targetCount: 1, accounts: { default: 1 },
    entryId: "primary", scheduleEdit: { revision: "a".repeat(64), editable: true, status: "ready", confirmedMinutes: 545 } }]}
    nowMinutes={700} timezone="Africa/Harare" date="2026-12-24" />);
  const slider = screen.getByRole("slider");
  expect(slider.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(slider.getAttribute("aria-valuenow")).toBe("545");
  fireEvent.click(slider);
  expect((screen.getByLabelText("Start time") as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByRole("button", { name: /pause/i })).toBeTruthy();
  expect(screen.getByText("Random delivery is active. These are saved recurrence times, not today’s dispatch times.")).toBeTruthy();
});

it("gates balancing separately, keeps a saved preference in fixed mode and saves its own revision", async () => {
  const gate = canBalanceDelivery(true, workloadWrites);
  expect(gate.allowed).toBe(true);
  for (const writes of [randomWrites, { ...workloadWrites, fields: randomWrites.fields }, { ...workloadWrites, enabled: false }]) {
    expect(canBalanceDelivery(true, writes).allowed).toBe(false);
  }
  const { rerender } = render(<RandomDeliveryForm delivery={randomDelivery} gate={{ allowed: true }} />);
  const control = () => screen.getByRole("checkbox", { name: "Balance account workloads" }) as HTMLInputElement;
  expect(control().disabled).toBe(true);
  rerender(<RandomDeliveryForm delivery={{ ...workloadDelivery, enabled: false, effectiveMode: "fixed",
    balance: { enabled: true, revision: "b".repeat(32), active: null } }} gate={{ allowed: true }} balanceGate={gate} />);
  expect(control().checked).toBe(true);
  expect(control().disabled).toBe(true);
  rerender(<RandomDeliveryForm delivery={workloadDelivery} gate={{ allowed: true }} balanceGate={gate} />);
  fireEvent.click(control());
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save workload balancing" })));
  expect(mocks.save).toHaveBeenCalledWith(true, "initial", "balance");
  expect(control().disabled).toBe(true);
});
