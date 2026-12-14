import type { ReactNode } from "react";
import Link from "next/link";
import Image from "next/image";
import { PRODUCT_NAME } from "@/src/config";
// Type-only, so this drags none of that module's bot adapters in.
import type { Attention } from "@/src/domains/console";
import { ConsoleNav, type NavCounts } from "@/app/_components/console-nav";
import { AutoRefresh } from "@/app/_components/auto-refresh";
import { Disclosure } from "@/app/_components/disclosure";
import { SignOut } from "./sign-out";
import { AccountLink } from "./account-link";
import { ConsoleStatusOutlet, ConsoleStatusProvider, PageNotice } from "./console-status";

/**
 * The console frame: a fixed sidebar carrying the brand, navigation and operator,
 * plus one floating status deck shared by every page;
 * everything else renders to the right. Narrow or short, the sidebar becomes a
 * bar across the top and the nav waits behind its Menu button.
 */
export function ConsoleShell({
  children,
  counts,
  attention = [],
  operator,
  homeLayout,
  campaignsLayout,
  groupsLayout,
  diagnosticsEnabled = false,
}: {
  children: ReactNode;
  counts: NavCounts;
  attention?: Attention[];
  operator: { name: string; meta: string };
  homeLayout?: boolean;
  campaignsLayout?: boolean;
  groupsLayout?: boolean;
  diagnosticsEnabled?: boolean;
}) {
  const navigation = <>
    <ConsoleNav counts={counts} />
    <div className="console-account">
      <AccountLink name={operator.name} meta={operator.meta} />
      <AutoRefresh />
    </div>
    <SignOut />
  </>;

  return (
    <ConsoleStatusProvider diagnosticsEnabled={diagnosticsEnabled}>
    <div className={groupsLayout ? "console-app console-app-home console-app-groups" : homeLayout ? "console-app console-app-home" : campaignsLayout ? "console-app console-app-campaigns" : "console-app"}>
      <aside className="console-sidebar">
        <div className="console-brand">
          <Image
            className="console-brand-mark"
            src="/logo.png"
            alt=""
            width={95}
            height={216}
            priority
          />
          <span className="console-brand-name">{PRODUCT_NAME}</span>
        </div>

        {/* Every page collapses to the same bar once the layout is compact; wider
            than that the disclosure is display: contents and this is the sidebar. */}
        <Disclosure className="console-menu" label="Menu">{navigation}</Disclosure>
      </aside>

      <section className="console-content">
        {attention.length ? <PageNotice heading="Workspace status" actions={<>{attention.filter(item => item.href).map(item => <p key={item.label}><Link prefetch={false} href={item.href!}>Review {item.label.toLowerCase()}</Link></p>)}</>}>{attention.map(item => <p key={item.label}>
          <strong>{item.label}</strong>{item.detail ? ` · ${item.detail}` : ""}
        </p>)}</PageNotice> : null}
        {children}
        <ConsoleStatusOutlet home={Boolean(homeLayout)} />
      </section>
    </div>
    </ConsoleStatusProvider>
  );
}
