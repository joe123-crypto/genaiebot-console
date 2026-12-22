import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { ConsoleShell } from "@/app/_components/console-shell";
import { ConsoleStatusCards, PageNotice } from "@/app/_components/console-status";
import { botDiagnosticsCard } from "@/app/_components/bot-diagnostics";
import { ConfirmDialog } from "@/app/_components/confirm-dialog";
import { PageHead } from "@/app/_components/ui";
import { ScheduleCounts } from "@/app/schedule/_components/schedule-counts";
import { homeStatus } from "./home-channel-status";
import "@/app/globals.css";

const initialPage = new URLSearchParams(window.location.search).get("page") ?? "home";
const initialPath = initialPage === "home" ? "/" : initialPage === "campaign-detail" ? "/campaigns/fixture" : `/${initialPage}`;
const channelStatus = homeStatus();
if (new URLSearchParams(window.location.search).has("partial")) {
  channelStatus.facebook.health = "stale";
  channelStatus.telegram = { health: "live", availability: "unsupported", lines: [] };
}
const names: Record<string, string> = { home: "Today", groups: "Groups", campaigns: "Campaigns", channels: "Channels", settings: "Settings", members: "Members", account: "Account", setup: "Setup", "customer-bot": "Customer Bot", subscription: "Subscription", "campaign-detail": "Campaign details", "new-campaign": "New campaign" };
const pageWidths: Record<string, number> = { members: 980, settings: 1080, setup: 1080, account: 820, "new-campaign": 1040 };
const bodyClasses: Record<string, string> = { members: "members-page", settings: "settings-page", setup: "settings-page", account: "account-page", "new-campaign": "new-campaign" };

function Notices({ warnings, updated }: { warnings: boolean; updated: boolean }) {
  const diagnostics = botDiagnosticsCard(warnings ? {
    targetHolds: Array.from({ length: 20 }, (_, index) => ({ line: "facebook", group: `business.${index}`, reason: updated ? "Updated connection warning" : "Reconnect the channel", heldAt: 1 })),
    whatsappRecovery: [{ line: "extention_1", state: "auth_required", action: "link" }],
  } : null);
  return <><ConsoleStatusCards cards={diagnostics ? [diagnostics] : []} />
    {warnings ? <PageNotice heading="2 lines not posting" actions={<button>Reconnect lines</button>}>default is unlinked. extention_1 is login required.</PageNotice> : null}
  </>;
}

/** Real shell, status publishers, and stylesheet; deterministic content needs no account. */
function ConsoleStatusLayout() {
  const [pathname, setPathname] = useState(initialPath);
  const page = pathname === "/" ? "home" : pathname.startsWith("/campaigns/") ? "campaign-detail" : pathname.split("/")[1];
  const [warnings, setWarnings] = useState(false);
  const [updated, setUpdated] = useState(false);
  const [modal, setModal] = useState(false);
  const [navigated, setNavigated] = useState(false);
  useEffect(() => {
    const back = () => {
      setPathname(window.location.pathname === "/console-status-layout" ? initialPath : window.location.pathname);
      setWarnings(false);
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  const title = navigated ? "Another page" : names[page];
  const rows = Array.from({ length: 40 }, (_, index) => <tr key={index}><td>Group {index + 1}</td><td>Active</td><td>{page === "campaigns" && index === 0 ? <a href="/campaigns/fixture">Campaign 1</a> : `Campaign ${index + 1}`}</td></tr>);
  const table = <><div className="filter-bar" data-testid="filters"><label>Search groups <input placeholder="Search groups" /></label></div>
    <div className="table-wrap groups-table-wrap" data-testid="scroller"><table className="data" data-testid="content"><thead><tr><th>Group</th><th>Status</th><th>Campaign</th></tr></thead><tbody>{rows}</tbody></table></div></>;
  return <PathnameContext.Provider value={pathname}><div style={{ display: "contents" }} onClickCapture={event => {
    if (!(event.target instanceof Element) || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest<HTMLAnchorElement>('a[href^="/"]');
    if (!link) return;
    event.preventDefault();
    window.history.pushState(null, "", link.href);
    setPathname(link.pathname);
    setWarnings(false);
  }}>
    <div data-testid="fixture-toolbar" style={{ position: "fixed", right: 0, top: 0, zIndex: 100 }}>
      <button onClick={() => setWarnings(value => !value)}>Toggle fixture warnings</button>
      <button onClick={() => setUpdated(value => !value)}>Update fixture warnings</button>
      <button onClick={() => setModal(true)}>Open fixture modal</button>
      <button onClick={() => setNavigated(true)}>Navigate fixture page</button>
    </div>
    <ConsoleShell counts={{ campaigns: 22, groupsNeedingReview: 7 }} operator={{ name: "Test Operator", meta: "Owner" }} contentMaxWidth={pageWidths[page]} homeLayout={page === "home"} groupsLayout={page === "groups"} campaignsLayout={page === "campaigns"}>
      <PageHead title={title} actions={<button className="btn">Page action</button>} meta={page === "home" ? "The campaign day, planned in Africa/Harare and shown in Africa/Algiers." : undefined} />
      {!navigated ? <Notices warnings={warnings} updated={updated} /> : null}
      {page === "home" ? <>
        <div className="home-summary"><div className="schedule-summary" data-testid="filters"><ScheduleCounts campaignsToday={8} channels={channelStatus} /></div></div>
        <section className="card day-timeline" data-testid="content"><div className="card-head">Day timeline</div><div className="timeline-scroll">Campaign schedule</div></section>
      </> : page === "groups" ? <div className="live-groups"><button>Join group</button><div className="card groups-results">{table}</div></div>
        : page === "campaigns" ? <div className="campaigns-viewport"><div className="card campaigns-table">{table}</div></div>
          : <div className={bodyClasses[page]}><section className="card card-pad" data-testid="filters"><label>Page setting <input /></label></section><section className="card card-pad" data-testid="content"><h2>{title} settings</h2><form>{Array.from({ length: 15 }, (_, i) => <p key={i}><label>Setting {i + 1} <input /></label></p>)}</form></section></div>}
      {modal ? <ConfirmDialog title="Fixture confirmation" confirmLabel="Confirm" onConfirm={() => setModal(false)} onClose={() => setModal(false)}><p>Warnings must stay behind this dialog.</p></ConfirmDialog> : null}
    </ConsoleShell>
  </div></PathnameContext.Provider>;
}

createRoot(document.getElementById("root")!).render(<ConsoleStatusLayout />);
