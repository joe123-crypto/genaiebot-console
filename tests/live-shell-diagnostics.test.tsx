// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { LiveShell } from "@/app/_components/live-shell";
import { useBotDiagnostics } from "@/app/_components/bot-diagnostics-context";

const reads = vi.hoisted(() => ({ liveFetch: vi.fn() }));
vi.mock("@/app/_components/use-live", () => ({ liveFetch: reads.liveFetch, useLivePoll: vi.fn() }));
vi.mock("@/app/_components/live-batch", () => ({ enableLiveBatch: vi.fn() }));
vi.mock("@/app/_components/console-shell", () => ({ ConsoleShell: ({ children }: { children: ReactNode }) => <section>{children}</section> }));

function Consumer() {
  const diagnostics = useBotDiagnostics();
  return <output aria-label="Recovery lines">{diagnostics?.whatsappRecovery?.length ?? 0}</output>;
}

beforeEach(() => {
  reads.liveFetch.mockImplementation(async (view: string) => view === "status"
    ? { whatsappRecovery: [{ line: "ads", state: "auth_required", action: "link" }] }
    : { campaignTotal: 22, groupsNeedingReview: 0 });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("shares the existing status poll on Home without inserting an inline diagnostics card", async () => {
  const view = render(<LiveShell homeLayout operator={{ name: "Joe", meta: "" }}><h1>Today</h1><Consumer /></LiveShell>);
  await waitFor(() => expect(screen.getByLabelText("Recovery lines").textContent).toBe("1"));
  expect(reads.liveFetch.mock.calls.map(([view]) => view)).toEqual(["navigation", "status"]);
  expect(view.container.querySelector(".banner")).toBeNull();
  expect(view.container.querySelector("section")?.firstElementChild?.tagName).toBe("H1");
});

it("preserves the diagnostics notice outside Home", async () => {
  const view = render(<LiveShell operator={{ name: "Joe", meta: "" }}><h1>Channels</h1></LiveShell>);
  await waitFor(() => expect(screen.getByText("Bot needs attention")).toBeDefined());
  expect(screen.getByRole("alert").textContent).toContain("ads: WhatsApp login required");
  expect(view.container.querySelector("section")?.firstElementChild?.classList.contains("banner")).toBe(true);
});
