"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** `render` gets the pager to place on the card's own heading line, or null
 *  when the card is behind or alone, so no card reserves room it may not use. */
export type StackCard = { key: string; name: string; priority?: number; render: (pager: ReactNode) => ReactNode };

/** Edges past this many are not drawn: a deck reads as a deck at two. */
const MAX_EDGES = 2;

/**
 * Cards on top of one another, highest priority in front, the rest showing
 * only their bottom edges. Home bounds the preview height so new warnings
 * and paging never move what sits below it.
 *
 * By default a changed deck resets to its first card. Status decks can keep
 * the reader's choice until it disappears or a higher-priority card arrives.
 */
export function CardStack({ cards, label, preserveChoice = false, itemLabel = "warning", onFrontChange }: {
  cards: StackCard[]; label: string; preserveChoice?: boolean; itemLabel?: "warning" | "status";
  onFrontChange?: (key: string | null) => void;
}) {
  const signature = JSON.stringify(cards.map(card => [card.key, card.priority ?? 0]));
  const [choice, setChoice] = useState(() => ({ signature, key: cards[0]?.key,
    priorities: Object.fromEntries(cards.map(card => [card.key, card.priority ?? 0])) }));
  let selectedKey = choice.key;
  if (choice.signature !== signature) {
    const current = cards.find(card => card.key === choice.key);
    const urgent = current && cards.find(card => (card.priority ?? 0) > (current.priority ?? 0)
      && (!(card.key in choice.priorities) || (card.priority ?? 0) > choice.priorities[card.key]));
    selectedKey = preserveChoice ? urgent?.key ?? current?.key ?? cards[0]?.key : cards[0]?.key;
    setChoice({ signature, key: selectedKey, priorities: Object.fromEntries(cards.map(card => [card.key, card.priority ?? 0])) });
  }
  const chosen = cards.findIndex((card) => card.key === selectedKey);
  const front = Math.max(0, chosen);
  const count = cards.length;
  const stack = useRef<HTMLDivElement>(null);
  /** Paging re-renders the pager inside a different card, so the button that
   *  had focus is gone; this puts focus back on its twin. */
  const refocus = useRef<"previous" | "next" | null>(null);
  const frontKey = cards[front]?.key ?? null;

  useEffect(() => {
    const direction = refocus.current;
    refocus.current = null;
    const root = stack.current;
    if (direction) root?.querySelector<HTMLButtonElement>(`.card-stack-item[data-depth="0"] [data-step="${direction}"]`)?.focus({ preventScroll: true });
    else if (root?.contains(document.activeElement) && document.activeElement?.closest('.card-stack-item[aria-hidden="true"]')) {
      root.querySelector<HTMLElement>('.card-stack-item[data-depth="0"] summary, .card-stack-item[data-depth="0"] button')?.focus({ preventScroll: true });
    }
  }, [frontKey]);

  useEffect(() => { onFrontChange?.(frontKey); }, [frontKey, onFrontChange]);

  if (count === 0) return null;
  function show(index: number) {
    setChoice({ ...choice, signature, key: cards[(index + count) % count].key });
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
    <button type="button" className="card-stack-step" data-step="previous" aria-label={`Previous ${itemLabel}`} title={`Previous ${itemLabel}`}
      onClick={() => step("previous")}><ChevronLeft size={14} aria-hidden /></button>
    <span className="card-stack-count">{front + 1} of {count}</span>
    <button type="button" className="card-stack-step" data-step="next" aria-label={`Next ${itemLabel}`} title={`Next ${itemLabel}`}
      onClick={() => step("next")}><ChevronRight size={14} aria-hidden /></button>
  </span>;

  return <div className="card-stack" ref={stack} role="group" aria-roledescription="card stack" aria-label={label}
    data-edges={count > 1 ? Math.min(count - 1, MAX_EDGES) : undefined}>
    {cards.map((card, index) => {
      const depth = (index - front + count) % count;
      const behind = depth > 0;
      /* The face is inert, not the item: an inert item would swallow the click
         on its edge. The item stays hidden from assistive tech, which pages
         with the buttons instead. */
      return <div key={card.key} className="card-stack-item" data-depth={Math.min(depth, MAX_EDGES + 1)}
        aria-hidden={behind || undefined} title={behind ? `Show: ${card.name}` : undefined}
        onClick={behind ? () => show(index) : undefined}>
        <div className="card-stack-face" inert={behind || undefined}>{card.render(behind || count === 1 ? null : pager)}</div>
      </div>;
    })}
    <p className="sr-only" aria-live="polite">{`${itemLabel === "warning" ? "Warning" : "Status"} ${front + 1} of ${count}: ${cards[front].name}`}</p>
  </div>;
}
