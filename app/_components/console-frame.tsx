"use client";

import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";

export const SIDEBAR_STORAGE_KEY = "genaie:sidebar-collapsed:v1";
const DESKTOP_QUERY = "(min-width: 1101px) and (min-height: 741px)";

function railTooltip(control: HTMLElement) {
  const box = control.getBoundingClientRect();
  const rail = control.closest(".console-sidebar")?.getBoundingClientRect();
  return { control, label: control.dataset.sidebarTooltip!, left: (rail?.right ?? box.right) + 8,
    top: Math.max(20, Math.min(window.innerHeight - 20, box.top + box.height / 2)) };
}

/** Browser-only navigation preferences; page and navigation slots can stay server-rendered. */
export function ConsoleFrame({ className, contentMaxWidth, brand, navigation, children }: {
  className: string;
  contentMaxWidth?: number;
  brand: ReactNode;
  navigation: ReactNode;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [tooltip, setTooltip] = useState<ReturnType<typeof railTooltip> | null>(null);
  const tooltipControl = tooltip?.control;
  const sidebarId = useId();

  useEffect(() => {
    try { setCollapsed(localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true"); }
    catch { /* Private browsing or storage policies must not disable navigation. */ }
  }, []);

  useEffect(() => {
    if (!tooltipControl) return;
    const hide = () => setTooltip(null);
    const scroll = () => {
      // Focusing a link can scroll the navigation itself. Keep that keyboard
      // label attached to its link instead of closing it on the scroll event.
      if (!tooltipControl.contains(document.activeElement)) { hide(); return; }
      const next = railTooltip(tooltipControl);
      const nav = tooltipControl.closest(".console-nav")?.getBoundingClientRect();
      const box = tooltipControl.getBoundingClientRect();
      if (nav && (box.bottom <= nav.top || box.top >= nav.bottom)) { hide(); return; }
      setTooltip(current => current?.control === tooltipControl ? next : current);
    };
    window.addEventListener("resize", hide);
    window.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("resize", hide);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [tooltipControl]);

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    setTooltip(null);
    try { localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next)); }
    catch { /* The current session still works without persistence. */ }
  }

  function showTooltip(target: EventTarget) {
    if (!collapsed || !window.matchMedia?.(DESKTOP_QUERY).matches || !(target instanceof Element)) return;
    const control = target.closest<HTMLElement>("[data-sidebar-tooltip]");
    if (!control) { setTooltip(null); return; }
    setTooltip(railTooltip(control));
  }

  const label = collapsed ? "Expand navigation" : "Collapse navigation";
  return <div className={className} data-sidebar-collapsed={collapsed || undefined}
    style={contentMaxWidth === undefined ? undefined : { "--content-max-width": `${contentMaxWidth}px` } as CSSProperties}>
    <aside className="console-sidebar" id={sidebarId}
      onMouseOver={event => showTooltip(event.target)} onMouseLeave={() => setTooltip(null)}
      onFocus={event => showTooltip(event.target)} onBlur={() => setTooltip(null)}
      onKeyDown={event => { if (event.key === "Escape") setTooltip(null); }}>
      <div className="console-brand-row">
        {brand}
        <button className="console-sidebar-toggle" type="button" onClick={toggle}
          aria-label={label} aria-expanded={!collapsed} aria-controls={sidebarId} data-sidebar-tooltip={label}>
          {collapsed ? <PanelLeftOpen size={18} aria-hidden /> : <PanelLeftClose size={18} aria-hidden />}
        </button>
      </div>
      {navigation}
    </aside>
    {children}
    {tooltip && collapsed ? createPortal(<div className="console-rail-tooltip" role="tooltip"
      style={{ left: tooltip.left, top: tooltip.top }}>{tooltip.label}</div>, document.body) : null}
  </div>;
}
