// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Save } from "lucide-react";
import { IconButton } from "@/app/_components/icon-button";
import { InfoPopover } from "@/app/_components/info-popover";
import { Section } from "@/app/_components/ui";

afterEach(cleanup);

describe("workspace action controls", () => {
  it("names an icon action and submits only when explicitly requested", () => {
    const click = vi.fn();
    render(<IconButton type="button" label="Save changes" tooltip="Save timeline changes" icon={Save} onClick={click} />);
    const button = screen.getByRole("button", { name: "Save changes" });
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("title")).toBe("Save timeline changes");
    expect(button.textContent).toBe("");
    fireEvent.click(button);
    expect(click).toHaveBeenCalledOnce();
  });

  it("keeps the action name while pending and prevents duplicate activation", () => {
    const click = vi.fn();
    const view = render(<IconButton type="submit" label="Save changes" tooltip="Save changes" icon={Save} pending onClick={click} />);
    const button = screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.querySelector(".action-spinner")).toBeTruthy();
    fireEvent.click(button);
    expect(click).not.toHaveBeenCalled();
    view.rerender(<IconButton type="submit" label="Save changes" tooltip="Read only" icon={Save} disabled />);
    expect(button.disabled).toBe(true);
  });
});

describe("nearby information", () => {
  it("opens on activation, names the panel, and restores focus on Escape", () => {
    render(<Section title="Day timeline" description="Drag a run to change its start time." />);
    const trigger = screen.getByRole("button", { name: "More about Day timeline" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger.closest(".heading-with-info")?.querySelector("h2")?.textContent).toBe("Day timeline");
    fireEvent.click(trigger);
    const panel = screen.getByRole("dialog", { name: "About Day timeline" });
    expect(within(panel).getByText("Drag a run to change its start time.")).toBeTruthy();
    expect(document.activeElement).toBe(panel);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on outside interaction or close, without activating the associated setting", () => {
    const toggle = vi.fn();
    render(<><label htmlFor="switch">Sending</label><InfoPopover label="Sending" contentId="sending-help">Posts while connected.</InfoPopover>
      <input id="switch" type="checkbox" aria-describedby="sending-help" onChange={toggle} />
      <button type="button">Outside</button></>);
    const trigger = screen.getByRole("button", { name: "More about Sending" });
    fireEvent.click(trigger);
    expect(toggle).not.toHaveBeenCalled();
    expect(document.getElementById("sending-help")?.textContent).toBe("Posts while connected.");
    fireEvent.click(screen.getByRole("button", { name: "Close information" }));
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stays within a native dialog and keeps its description ID available while closed", () => {
    render(<dialog open><InfoPopover label="Line name" contentId="line-name-help">Customers never see this name.</InfoPopover></dialog>);
    const trigger = screen.getByRole("button", { name: "More about Line name" });
    expect(document.getElementById("line-name-help")).toBeTruthy();
    fireEvent.click(trigger);
    const panel = screen.getByRole("dialog", { name: "About Line name" });
    expect(panel.parentElement?.tagName).toBe("DIALOG");
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(document.activeElement).toBe(trigger);
  });
});
