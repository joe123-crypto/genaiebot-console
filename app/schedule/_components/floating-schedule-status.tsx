"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import { CardStack } from "@/app/_components/card-stack";
import type { StackCard } from "@/app/_components/card-stack";

/** Lives outside the timeline's scroll area. Only the front card can expand. */
export function FloatingScheduleStatus({ cards }: { cards: StackCard[] }) {
  const root = useRef<HTMLDivElement>(null);
  const measure = useCallback(() => {
    const element = root.current;
    if (!element) return;
    const details = element.querySelector<HTMLElement>('.card-stack-item[data-depth="0"] details[open] .summary-warning-extra');
    const top = details?.getBoundingClientRect().top ?? element.getBoundingClientRect().bottom;
    element.style.setProperty("--status-details-space", `${Math.max(0, window.innerHeight - top - 16)}px`);
  }, []);
  const visible = cards.length > 0;
  useLayoutEffect(() => {
    if (!visible || !root.current) return;
    const element = root.current;
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    element.addEventListener("toggle", measure, true);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      observer?.disconnect();
      element.removeEventListener("toggle", measure, true);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [visible, measure]);
  const collapse = useCallback(() => {
    root.current?.querySelectorAll<HTMLDetailsElement>("details[open]").forEach(details => {
      details.open = false;
      details.dispatchEvent(new Event("toggle"));
    });
  }, []);

  if (!cards.length) return null;
  return <div className="floating-schedule-status" ref={root}>
    <CardStack cards={cards} label="Schedule statuses" itemLabel="status" preserveChoice onFrontChange={collapse} />
  </div>;
}
