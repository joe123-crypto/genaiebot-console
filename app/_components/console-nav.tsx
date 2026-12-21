"use client";

import { usePathname } from "next/navigation";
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
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type NavCounts = { groupsNeedingReview?: number; campaigns?: number };

const items: ReadonlyArray<{ href: string; label: string; icon: LucideIcon }> = [
  { href: "/", label: "Home", icon: House },
  { href: "/groups", label: "Groups", icon: Users },
  { href: "/campaigns", label: "Campaigns", icon: Megaphone },
  { href: "/customer-bot", label: "Customer Bot", icon: Bot },
  { href: "/channels", label: "Channels", icon: MessageCircle },
  { href: "/members", label: "Members", icon: UsersRound },
  { href: "/settings", label: "Settings", icon: SlidersHorizontal },
  { href: "/subscription", label: "Subscription", icon: CalendarClock },
];

export function ConsoleNav({ counts }: { counts: NavCounts }) {
  const pathname = usePathname() || "/";

  return (
    <nav className="console-nav" aria-label="Console sections">
      {items.map(({ href, label, icon: Icon }) => {
        // Only "/" is matched exactly; every other section also owns its subpaths.
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        const count =
          href === "/groups"
            ? counts.groupsNeedingReview
            : href === "/campaigns"
              ? counts.campaigns
              : undefined;

        return (
          <Link prefetch={false}
            key={href}
            href={href}
            className="console-nav-item"
            aria-label={count ? `${label} ${count}` : label}
            data-sidebar-tooltip={count ? `${label} (${count})` : label}
            aria-current={active ? "page" : undefined}
          >
            <Icon size={17} strokeWidth={2} aria-hidden />
            <span className="console-nav-label">{label}</span>
            {count ? <span className="console-nav-count">{count}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
