// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { ConsoleShell } from "@/app/_components/console-shell";
import { SIDEBAR_STORAGE_KEY } from "@/app/_components/console-frame";

vi.mock("next/navigation", () => ({ usePathname: () => "/members" }));
vi.mock("next/image", () => ({ default: ({ priority: _priority, ...props }: React.ImgHTMLAttributes<HTMLImageElement> & { priority?: boolean }) => <img {...props} /> }));
vi.mock("@/app/_components/console-status", () => ({
  ConsoleStatusProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ConsoleStatusOutlet: () => null,
  PageNotice: () => null,
}));

const shell = (title = "Members") => <ConsoleShell counts={{ campaigns: 22 }}
  operator={{ name: "Test Operator", meta: "Owner" }} contentMaxWidth={980}>
  <h1>{title}</h1><input aria-label="Unsaved setting" defaultValue="Original" />
</ConsoleShell>;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("toggles the rail without remounting page content and remembers it across navigation and remounts", () => {
  const view = render(shell());
  const frame = view.container.querySelector(".console-app")!;
  expect(frame.hasAttribute("data-sidebar-collapsed")).toBe(false);
  expect((frame as HTMLElement).style.getPropertyValue("--content-max-width")).toBe("980px");
  const input = screen.getByLabelText("Unsaved setting");
  fireEvent.change(input, { target: { value: "Unsaved changes" } });
  fireEvent.click(screen.getByRole("button", { name: "Collapse navigation" }));
  expect(frame.hasAttribute("data-sidebar-collapsed")).toBe(true);
  expect(screen.getByRole("button", { name: "Expand navigation" }).getAttribute("aria-expanded")).toBe("false");
  expect((input as HTMLInputElement).value).toBe("Unsaved changes");
  view.rerender(shell("Settings"));
  expect(screen.getByLabelText("Unsaved setting")).toBe(input);
  expect(localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe("true");
  view.unmount();
  render(shell());
  fireEvent.click(screen.getByRole("button", { name: "Expand navigation" }));
  expect(localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe("false");
});

it("keeps navigation, account, and sign-out names accessible and shows rail labels on focus", () => {
  localStorage.setItem(SIDEBAR_STORAGE_KEY, "true");
  render(shell());
  expect(screen.getByRole("link", { name: "Members" }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("link", { name: /Test Operator/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  const campaigns = screen.getByRole("link", { name: "Campaigns 22" });
  fireEvent.focus(campaigns);
  expect(screen.getByRole("tooltip").textContent).toBe("Campaigns (22)");
  fireEvent.keyDown(campaigns, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.mouseOver(campaigns);
  expect(screen.getByRole("tooltip").textContent).toBe("Campaigns (22)");
  fireEvent.scroll(window);
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("still toggles when reading and writing browser storage are denied", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("Storage denied"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage denied"); });
  render(shell());
  fireEvent.click(screen.getByRole("button", { name: "Collapse navigation" }));
  fireEvent.click(screen.getByRole("button", { name: "Expand navigation" }));
  expect(screen.getByRole("button", { name: "Collapse navigation" })).toBeTruthy();
});

it("hydrates expanded server markup before restoring the browser preference", async () => {
  localStorage.setItem(SIDEBAR_STORAGE_KEY, "true");
  const container = document.createElement("div");
  document.body.append(container);
  container.innerHTML = renderToString(shell());
  expect(container.querySelector("[data-sidebar-collapsed]")).toBeNull();
  const errors: unknown[] = [];
  let root: ReturnType<typeof hydrateRoot>;
  await act(async () => { root = hydrateRoot(container, shell(), { onRecoverableError: error => errors.push(error) }); });
  expect(container.querySelector("[data-sidebar-collapsed]")).toBeTruthy();
  expect(errors).toEqual([]);
  act(() => root.unmount());
  container.remove();
});
