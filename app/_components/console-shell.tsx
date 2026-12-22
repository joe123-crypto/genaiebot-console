import type { ReactNode } from "react";
import Link from "next/link";
import Image from "next/image";
import { PRODUCT_NAME } from "@/src/config";
// Type-only, so this drags none of that module's bot adapters in.
import type { Attention } from "@/src/domains/console";
import { ConsoleNav, MobileConsoleNav, type NavCounts } from "@/app/_components/console-nav";
import { AutoRefresh } from "@/app/_components/auto-refresh";
import { Disclosure } from "@/app/_components/disclosure";
import { SignOut } from "./sign-out";
import { AccountLink } from "./account-link";
import { ConsoleStatusOutlet, ConsoleStatusProvider, PageNotice } from "./console-status";
import { ConsoleFrame } from "./console-frame";

/**
 * The console frame: a fixed sidebar carrying the brand, navigation and operator,
 * plus one floating status deck shared by every page;
 * everything else renders to the right. Narrow or short, the sidebar becomes a
 * bar across the top. Tablets use its Menu button; phones use bottom tabs.
 */
export function ConsoleShell({
  children,
  counts,
  attention = [],
  operator,
  homeLayout,
  campaignsLayout,
  groupsLayout,
  contentMaxWidth,
  diagnosticsEnabled = false,
}: {
  children: ReactNode;
  counts: NavCounts;
  attention?: Attention[];
  operator: { name: string; meta: string };
  homeLayout?: boolean;
  campaignsLayout?: boolean;
  groupsLayout?: boolean;
  contentMaxWidth?: number;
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
    <ConsoleFrame className={groupsLayout ? "console-app console-app-home console-app-groups" : homeLayout ? "console-app console-app-home" : campaignsLayout ? "console-app console-app-campaigns" : "console-app"}
      contentMaxWidth={contentMaxWidth}
      brand={<div className="console-brand">
          <Image
            className="console-brand-mark"
            src="/logo.png"
            alt=""
            width={95}
            height={216}
            priority
          />
          <span className="console-brand-name">{PRODUCT_NAME}</span>
        </div>}
      navigation={<Disclosure className="console-menu" label="Menu">{navigation}</Disclosure>}>

      <section className="console-content">
        {attention.length ? <PageNotice heading="Workspace status" actions={<>{attention.filter(item => item.href).map(item => <p key={item.label}><Link prefetch={false} href={item.href!}>Review {item.label.toLowerCase()}</Link></p>)}</>}>{attention.map(item => <p key={item.label}>
          <strong>{item.label}</strong>{item.detail ? ` · ${item.detail}` : ""}
        </p>)}</PageNotice> : null}
        {children}
        <ConsoleStatusOutlet />
      </section>
      <MobileConsoleNav counts={counts} operator={operator} />
    </ConsoleFrame>
    </ConsoleStatusProvider>
  );
}
