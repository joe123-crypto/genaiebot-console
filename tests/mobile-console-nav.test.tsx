// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConsoleNav, MobileConsoleNav } from "@/app/_components/console-nav";
import { MOBILE_LAYOUT_QUERY } from "@/app/_components/use-mobile-layout";

const route = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname }));
const operator = { name: "Test Operator", meta: "Owner · test@example.com" };
const counts = { groupsNeedingReview: 7, campaigns: 22 };
const more = () => screen.getByRole("button", { name: "More" });
const panel = () => screen.getByRole("group", { name: "More" });
let resize: (width: number) => void;

beforeEach(() => {
  route.pathname = "/";
  let width = 375;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() { return query === MOBILE_LAYOUT_QUERY && width <= 760; },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  resize = next => { width = next; listeners.forEach(listener => listener()); };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("mobile console navigation", () => {
  it("offers four primary destinations with shared counts and hides closed More links", () => {
    render(<MobileConsoleNav counts={counts} operator={operator} />);
    expect(screen.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["/", "/groups", "/campaigns", "/channels"]);
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Groups (7)" }).textContent).toContain("7");
    expect(screen.getByRole("link", { name: "Campaigns (22)" }).textContent).toContain("22");
    expect(more().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("group", { name: "More" })).toBeNull();
  });

  it.each(["/groups/example", "/campaigns/example/captions/0/edit", "/channels/accounts"])("highlights the owning section for %s", pathname => {
    route.pathname = pathname;
    const { container } = render(<><ConsoleNav counts={counts} /><MobileConsoleNav counts={counts} operator={operator} /></>);
    const active = container.querySelectorAll('a[aria-current="page"]');
    expect(active).toHaveLength(2);
    expect(active[0].getAttribute("href")).toBe(`/${pathname.split("/")[1]}`);
    expect(active[1].getAttribute("href")).toBe(active[0].getAttribute("href"));
  });

  it.each(["/customer-bot", "/members", "/settings/profile", "/subscription", "/account"])("highlights More for %s and provides every secondary destination", pathname => {
    route.pathname = pathname;
    render(<MobileConsoleNav counts={{}} operator={operator} />);
    expect(more().hasAttribute("data-active")).toBe(true);
    fireEvent.click(more());
    expect(more().getAttribute("aria-expanded")).toBe("true");
    expect(panel().id).toBe(more().getAttribute("aria-controls"));
    expect(within(panel()).getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["/customer-bot", "/members", "/settings", "/subscription", "/account"]);
    expect(within(panel()).getByRole("link", { name: /Test Operator/ }).textContent).toContain(operator.meta);
    expect(within(panel()).getByRole("status").textContent).toMatch(/updates/i);
    expect(within(panel()).getByRole("button", { name: "Sign out" })).toBeDefined();
  });

  it("dismisses on Escape and restores focus to More", () => {
    render(<MobileConsoleNav counts={counts} operator={operator} />);
    fireEvent.click(more());
    const link = within(panel()).getByRole("link", { name: "Members" });
    link.focus();
    fireEvent.keyDown(link, { key: "Escape" });
    expect(more().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(more());
  });

  it("dismisses on outside pointer, focus leaving, and destination selection", () => {
    render(<><button>Outside</button><MobileConsoleNav counts={counts} operator={operator} /></>);
    fireEvent.click(more());
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByRole("group", { name: "More" })).toBeNull();
    fireEvent.click(more());
    act(() => { within(panel()).getByRole("link", { name: "Members" }).focus(); });
    act(() => { screen.getByRole("button", { name: "Outside" }).focus(); });
    expect(screen.queryByRole("group", { name: "More" })).toBeNull();
    fireEvent.click(more());
    const account = within(panel()).getByRole("link", { name: /Test Operator/ });
    account.addEventListener("click", event => event.preventDefault());
    fireEvent.click(account);
    expect(screen.queryByRole("group", { name: "More" })).toBeNull();
  });

  it("dismisses after route changes and when leaving mobile, without reopening on return", () => {
    const view = render(<MobileConsoleNav counts={counts} operator={operator} />);
    fireEvent.click(more());
    route.pathname = "/settings";
    view.rerender(<MobileConsoleNav counts={counts} operator={operator} />);
    expect(screen.queryByRole("group", { name: "More" })).toBeNull();
    fireEvent.click(more());
    act(() => resize(761));
    act(() => resize(375));
    expect(screen.queryByRole("group", { name: "More" })).toBeNull();
  });

  it("updates badges without closing More and omits zero counts", () => {
    const view = render(<MobileConsoleNav counts={{}} operator={operator} />);
    expect(screen.getByRole("link", { name: "Groups" }).querySelector(".console-nav-count")).toBeNull();
    fireEvent.click(more());
    view.rerender(<MobileConsoleNav counts={counts} operator={operator} />);
    expect(panel()).toBeDefined();
    expect(screen.getByRole("link", { name: "Campaigns (22)" })).toBeDefined();
  });
});
