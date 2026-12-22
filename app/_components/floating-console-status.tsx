"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import { CardStack } from "@/app/_components/card-stack";
import type { StackCard } from "@/app/_components/card-stack";
import { MOBILE_LAYOUT_QUERY } from "@/app/_components/use-mobile-layout";

/** The shell owns this overlay, outside all page and table scrollers. */
export function FloatingConsoleStatus({ cards }: { cards: StackCard[] }) {
  const root = useRef<HTMLDivElement>(null);
  const measure = useCallback(() => {
    const element = root.current;
    if (!element) return;
    const viewport = window.visualViewport;
    const viewportTop = viewport?.offsetTop ?? 0;
    const mobile = window.matchMedia?.(MOBILE_LAYOUT_QUERY).matches ?? false;
    const nav = document.querySelector(".console-sidebar")?.getBoundingClientRect();
    const bounds = element.getBoundingClientRect();
    const navBottom = nav && nav.right > bounds.left && nav.left < bounds.right ? nav.bottom : viewportTop;
    const bar = document.querySelector(".console-mobile-bar")?.getBoundingClientRect();
    const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
    const detailsBottom = mobile && bar?.height ? Math.min(viewportBottom, bar.top) : viewportBottom;
    if (mobile) element.style.setProperty("--status-top", `${Math.max(viewportTop, navBottom)}px`);
    const face = element.querySelector<HTMLElement>('.card-stack-item[data-depth="0"] .summary-warning')?.getBoundingClientRect();
    const details = element.querySelector<HTMLElement>('.card-stack-item[data-depth="0"] details[open] .summary-warning-extra');
    const space = mobile
      ? detailsBottom - (details?.getBoundingClientRect().top ?? face?.bottom ?? bounds.bottom) - 16
      : (face?.top ?? bounds.top) - Math.max(viewportTop, navBottom) - 16;
    element.style.setProperty("--status-details-space", `${Math.max(0, space)}px`);
  }, []);
  const visible = cards.length > 0;
  useLayoutEffect(() => {
    if (!visible || !root.current) return;
    const element = root.current;
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    const nav = document.querySelector(".console-sidebar");
    if (nav) observer?.observe(nav, { box: "border-box" });
    const bar = document.querySelector(".console-mobile-bar");
    if (bar) observer?.observe(bar, { box: "border-box" });
    element.addEventListener("toggle", measure, true);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    window.visualViewport?.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("scroll", measure);
    return () => {
      observer?.disconnect();
      element.removeEventListener("toggle", measure, true);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      window.visualViewport?.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("scroll", measure);
    };
  }, [visible, measure]);
  const collapse = useCallback(() => {
    root.current?.querySelectorAll<HTMLDetailsElement>("details[open]").forEach(details => {
      details.open = false;
      details.dispatchEvent(new Event("toggle"));
    });
  }, []);

  if (!cards.length) return null;
  return <div className="floating-console-status" ref={root}>
    <CardStack cards={cards} label="Console statuses" itemLabel="status" preserveChoice onFrontChange={collapse} />
  </div>;
}
