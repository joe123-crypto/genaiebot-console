"use client";

import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import {
  Bot,
  House,
  Megaphone,
  MessageCircle,
  SlidersHorizontal,
  CalendarClock,
  Users,
  UsersRound,
  Ellipsis,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { AccountLink } from "./account-link";
import { AutoRefresh } from "./auto-refresh";
import { SignOut } from "./sign-out";
import { useMobileLayout } from "./use-mobile-layout";

export type NavCounts = { groupsNeedingReview?: number; campaigns?: number };

type NavItem = { href: string; label: string; icon: LucideIcon };
const items: ReadonlyArray<NavItem> = [
  { href: "/", label: "Home", icon: House },
  { href: "/groups", label: "Groups", icon: Users },
  { href: "/campaigns", label: "Campaigns", icon: Megaphone },
  { href: "/customer-bot", label: "Customer Bot", icon: Bot },
  { href: "/channels", label: "Channels", icon: MessageCircle },
  { href: "/members", label: "Members", icon: UsersRound },
  { href: "/settings", label: "Settings", icon: SlidersHorizontal },
  { href: "/subscription", label: "Subscription", icon: CalendarClock },
];

const mobileItems = ["/", "/groups", "/campaigns", "/channels"].map(href => items.find(item => item.href === href)!);
const moreItems = items.filter(item => !mobileItems.includes(item));
const isActive = (pathname: string, href: string) => pathname === href || (href !== "/" && pathname.startsWith(`${href}/`));

function NavigationLink({ item: { href, label, icon: Icon }, pathname, counts, mobile = false }: {
  item: NavItem; pathname: string; counts: NavCounts; mobile?: boolean;
}) {
  const count = href === "/groups" ? counts.groupsNeedingReview : href === "/campaigns" ? counts.campaigns : undefined;
  return <Link prefetch={false} href={href}
    className={mobile ? "console-mobile-tab" : "console-nav-item"}
    aria-label={mobile ? (count ? `${label} (${count})` : label) : (count ? `${label} ${count}` : label)}
    data-sidebar-tooltip={count ? `${label} (${count})` : label}
    aria-current={isActive(pathname, href) ? "page" : undefined}>
    <span className="console-nav-icon"><Icon size={mobile ? 22 : 17} strokeWidth={2} aria-hidden />
      {mobile && count ? <span className="console-nav-count">{count}</span> : null}
    </span>
    <span className="console-nav-label">{label}</span>
    {!mobile && count ? <span className="console-nav-count">{count}</span> : null}
  </Link>;
}

export function ConsoleNav({ counts }: { counts: NavCounts }) {
  const pathname = usePathname() || "/";

  return (
    <nav className="console-nav" aria-label="Console sections">
      {items.map(item => <NavigationLink key={item.href} item={item} pathname={pathname} counts={counts} />)}
    </nav>
  );
}

/** The same destinations and live counts as the sidebar, arranged for a phone. */
export function MobileConsoleNav({ counts, operator }: {
  counts: NavCounts; operator: { name: string; meta: string };
}) {
  const pathname = usePathname() || "/";
  const mobile = useMobileLayout();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const moreActive = moreItems.some(item => isActive(pathname, item.href)) || isActive(pathname, "/account");

  useEffect(() => { setOpen(false); }, [pathname, mobile]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  return <nav className="console-mobile-nav" aria-label="Mobile console sections" ref={root}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onClick={event => {
      if (event.target instanceof Element && event.target.closest("a[href]")) setOpen(false);
    }}
    onKeyDown={event => {
      if (event.key !== "Escape" || !open) return;
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }}>
    <div className="console-mobile-bar">
      {mobileItems.map(item => <NavigationLink key={item.href} item={item} pathname={pathname} counts={counts} mobile />)}
      <button type="button" className="console-mobile-tab console-more-trigger" aria-label="More" ref={trigger}
        data-active={moreActive || open || undefined}
        aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(value => !value)}>
        <span className="console-nav-icon"><Ellipsis size={22} strokeWidth={2} aria-hidden /></span>
      </button>
    </div>
    <div className="console-mobile-more" id={panelId} hidden={!open} role="group" aria-label="More">
      {open ? <>
        {moreItems.map(item => <NavigationLink key={item.href} item={item} pathname={pathname} counts={counts} />)}
        <div className="console-account">
          <AccountLink name={operator.name} meta={operator.meta} />
          <AutoRefresh />
        </div>
        <SignOut />
      </> : null}
    </div>
  </nav>;
}
