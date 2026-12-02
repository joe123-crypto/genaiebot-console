"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** `render` gets the pager to place on the card's own heading line, or null
 *  when the card is behind or alone, so no card reserves room it may not use. */
export type StackCard = { key: string; name: string; render: (pager: ReactNode) => ReactNode };

/** Edges past this many are not drawn: a deck reads as a deck at two. */
const MAX_EDGES = 2;

/**
 * Cards on top of one another, highest priority in front, the rest showing
 * only their bottom edges. Every card is rendered, so the stack is as tall as
 * its tallest card and paging never moves what sits below it.
 *
 * The card in front is the reader's choice only for as long as the same cards
 * are on the table: once one arrives or leaves, the top-priority card is shown
 * again, so a new and more urgent warning can never be left behind another.
 */
export function CardStack({ cards, label }: { cards: StackCard[]; label: string }) {
  const keys = cards.map((card) => card.key).join("\n");
  const [choice, setChoice] = useState<{ keys: string; key: string } | null>(null);
  const chosen = choice?.keys === keys ? cards.findIndex((card) => card.key === choice.key) : -1;
  const front = Math.max(0, chosen);
  const count = cards.length;
  const stack = useRef<HTMLDivElement>(null);
  /** Paging re-renders the pager inside a different card, so the button that
   *  had focus is gone; this puts focus back on its twin. */
  const refocus = useRef<"previous" | "next" | null>(null);

  useEffect(() => {
    const direction = refocus.current;
    refocus.current = null;
    if (!direction) return;
    stack.current?.querySelector<HTMLButtonElement>(`.card-stack-item[data-depth="0"] [data-step="${direction}"]`)
      ?.focus({ preventScroll: true });
  }, [front]);

  if (count === 0) return null;
  if (count === 1) return <div className="card-stack" aria-label={label} role="group">
    <div className="card-stack-item" data-depth={0}><div className="card-stack-face">{cards[0].render(null)}</div></div>
  </div>;

  function show(index: number) {
    setChoice({ keys, key: cards[(index + count) % count].key });
  }
  function step(direction: "previous" | "next") {
    refocus.current = direction;
    show(front + (direction === "next" ? 1 : -1));
  }
  function keyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    step(event.key === "ArrowRight" ? "next" : "previous");
  }

  const pager = <span className="card-stack-pager" onKeyDown={keyDown}>
    <button type="button" className="card-stack-step" data-step="previous" aria-label="Previous warning" title="Previous warning"
      onClick={() => step("previous")}><ChevronLeft size={14} aria-hidden /></button>
    <span className="card-stack-count">{front + 1} of {count}</span>
    <button type="button" className="card-stack-step" data-step="next" aria-label="Next warning" title="Next warning"
      onClick={() => step("next")}><ChevronRight size={14} aria-hidden /></button>
  </span>;

  return <div className="card-stack" ref={stack} role="group" aria-roledescription="card stack" aria-label={label}
    data-edges={Math.min(count - 1, MAX_EDGES)}>
    {cards.map((card, index) => {
      const depth = (index - front + count) % count;
      const behind = depth > 0;
      /* The face is inert, not the item: an inert item would swallow the click
         on its edge. The item stays hidden from assistive tech, which pages
         with the buttons instead. */
      return <div key={card.key} className="card-stack-item" data-depth={Math.min(depth, MAX_EDGES + 1)}
        aria-hidden={behind || undefined} title={behind ? `Show: ${card.name}` : undefined}
        onClick={behind ? () => show(index) : undefined}>
        <div className="card-stack-face" inert={behind || undefined}>{card.render(behind ? null : pager)}</div>
      </div>;
    })}
    <p className="sr-only" aria-live="polite">{chosen >= 0 ? `Warning ${front + 1} of ${count}: ${cards[front].name}` : ""}</p>
  </div>;
}
