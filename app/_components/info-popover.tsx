"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info, X } from "lucide-react";

/** Portal out of clipped tables; stay inside a native dialog's focus boundary. */
export function InfoPopover({ label, children, contentId }: { label: string; children: ReactNode; contentId?: string }) {
  const generatedId = useId();
  const id = contentId ?? `${generatedId}-content`;
  const [open, setOpen] = useState(false);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });

  useEffect(() => { setHost(trigger.current?.closest("dialog") ?? document.body); }, []);

  useLayoutEffect(() => {
    if (!open || !host) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      const box = panel.current?.getBoundingClientRect();
      if (!anchor || !box) return;
      const height = window.innerHeight;
      const width = window.innerWidth;
      const below = anchor.bottom + 8;
      setPosition({
        top: Math.max(8, Math.min(below + box.height <= height - 8 ? below : anchor.top - box.height - 8, height - box.height - 8)),
        left: Math.max(8, Math.min(anchor.left, width - box.width - 8)),
      });
    };
    place();
    panel.current?.focus({ preventScroll: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (panel.current) observer?.observe(panel.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, host]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (panel.current?.contains(event.target as Node) || trigger.current?.contains(event.target as Node)) return;
      setOpen(false);
      // Default pointer behavior can then focus the control that was clicked.
      trigger.current?.focus({ preventScroll: true });
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    const leave = (event: FocusEvent) => {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape, true);
    document.addEventListener("focusin", leave);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("focusin", leave);
    };
  }, [open]);

  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  return <span className="info-control">
    <button ref={trigger} type="button" className="info-button" aria-label={`More about ${label}`}
      title={`More about ${label}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={`${generatedId}-panel`}
      onClick={() => setOpen(value => !value)}><Info size={15} aria-hidden="true" /></button>
    {host && createPortal(<div ref={panel} id={`${generatedId}-panel`} className="info-popover" role="dialog"
      aria-label={`About ${label}`} tabIndex={-1} hidden={!open} style={position}>
      <div className="info-popover-head"><strong>{open ? label : null}</strong>
        <button type="button" className="info-button" aria-label="Close information" onClick={close}><X size={15} aria-hidden="true" /></button>
      </div>
      <div id={id} className="info-popover-content">{children}</div>
    </div>, host)}
  </span>;
}
