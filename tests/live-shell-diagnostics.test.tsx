// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveShell } from "@/app/_components/live-shell";
import { ConsoleShell } from "@/app/_components/console-shell";
import { PageNotice } from "@/app/_components/console-status";

const reads = vi.hoisted(() => ({ liveFetch: vi.fn(), polls: [] as (() => Promise<void>)[] }));
vi.mock("@/app/_components/use-live", () => ({ liveFetch: reads.liveFetch, useLivePoll: (read: () => Promise<void>) => { reads.polls.push(read); } }));
vi.mock("@/app/_components/live-batch", () => ({ enableLiveBatch: vi.fn() }));
vi.mock("@/app/_components/console-nav", () => ({ ConsoleNav: () => <nav>Navigation</nav>, MobileConsoleNav: () => null }));
vi.mock("@/app/_components/sign-out", () => ({ SignOut: () => <button>Sign out</button> }));
vi.mock("@/app/_components/account-link", () => ({ AccountLink: () => <span>Joe</span> }));
vi.mock("@/app/_components/auto-refresh", () => ({ AutoRefresh: () => null }));

beforeEach(() => {
  reads.polls.length = 0;
  reads.liveFetch.mockImplementation(async (view: string) => view === "status"
    ? { whatsappRecovery: [{ line: "ads", state: "auth_required", action: "link" }] }
    : { campaignTotal: 22, groupsNeedingReview: 0 });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

for (const layout of [{ homeLayout: true }, { groupsLayout: true }, { campaignsLayout: true }, {}]) {
  it(`floats diagnostics in the real shell for ${JSON.stringify(layout)}`, async () => {
    const view = render(<LiveShell {...layout} operator={{ name: "Joe", meta: "" }}><h1>Page heading</h1></LiveShell>);
    await waitFor(() => expect(screen.getByText("Bot needs attention")).toBeDefined());
    expect(reads.liveFetch.mock.calls.filter(([view]) => view === "status")).toHaveLength(1);
    expect(reads.liveFetch.mock.calls.filter(([view]) => view === "navigation")).toHaveLength(1);
    expect(view.container.querySelectorAll(".floating-console-status")).toHaveLength(1);
    expect(view.container.querySelector(".banner")?.closest(".floating-console-status")).not.toBeNull();
    expect(view.container.querySelector(".console-content")?.firstElementChild?.tagName).toBe("H1");
    expect(screen.getByRole("alert").textContent).toContain("ads: WhatsApp login required");
  });
}

it("supports direct ConsoleShell pages and removes diagnostics after a clear status poll", async () => {
  const view = render(<ConsoleShell diagnosticsEnabled counts={{}} operator={{ name: "Joe", meta: "" }}><h1>Channels</h1></ConsoleShell>);
  await waitFor(() => expect(screen.getByText("Bot needs attention")).toBeDefined());
  fireEvent.click(screen.getByLabelText("Expand Bot needs attention"));
  expect(screen.getByRole("link", { name: "Review channel connections" }).getAttribute("href")).toBe("/channels");
  reads.liveFetch.mockResolvedValue({});
  await act(async () => { await reads.polls.at(-1)!(); });
  expect(view.container.querySelector(".floating-console-status")).toBeNull();
});

it("does not poll a bot during setup but still floats page feedback", () => {
  const view = render(<ConsoleShell counts={{}} operator={{ name: "Joe", meta: "" }}>
    <h1>Setup</h1><PageNotice heading="Setup failed" tone="error">Try again.</PageNotice>
  </ConsoleShell>);
  expect(reads.liveFetch).not.toHaveBeenCalled();
  expect(view.container.querySelectorAll(".floating-console-status")).toHaveLength(1);
  expect(view.container.querySelector(".console-content")?.firstElementChild?.tagName).toBe("H1");
});
