import { createRoot } from "react-dom/client";
import { useState, type ReactNode } from "react";
import { FloatingScheduleStatus } from "@/app/schedule/_components/floating-schedule-status";
import { botDiagnosticsCard } from "@/app/_components/bot-diagnostics";
import { SummaryWarningCard } from "@/app/_components/summary-warning";
import { PageHead } from "@/app/_components/ui";
import "@/app/globals.css";

/** Real warning components and stylesheet, with deterministic Home content. */
function HomeStatusLayout() {
  const [warnings, setWarnings] = useState(false);
  const [updated, setUpdated] = useState(false);
  const diagnostics = botDiagnosticsCard(warnings ? {
    targetHolds: Array.from({ length: 20 }, (_, index) => ({ line: "facebook", group: `business.${index}`, reason: updated ? "Updated connection warning" : "Reconnect the channel", heldAt: 1 })),
    whatsappRecovery: [{ line: "extention_1", state: "auth_required", action: "link" }],
  } : null);
  const cards = diagnostics ? [diagnostics, { key: "lines", name: "2 lines not posting", priority: 60,
    render: (pager: ReactNode) => <SummaryWarningCard heading="2 lines not posting" warning pager={pager} rows={["default is unlinked.", "extention_1 is login required."]} /> }] : [];
  return <>
    <div style={{ position: "fixed", right: 0, top: 0, zIndex: 100 }}>
      <button onClick={() => setWarnings(value => !value)}>Toggle fixture warnings</button>
      <button onClick={() => setUpdated(value => !value)}>Update fixture warnings</button>
    </div>
    <div className="console-app console-app-home">
      <aside className="console-sidebar"><div className="console-brand">Genaie</div></aside>
      <section className="console-content">
        <PageHead title="Today" meta="The campaign day, planned in Africa/Harare and shown in Africa/Algiers." />
        <FloatingScheduleStatus cards={cards} />
        <div className="home-summary"><div className="schedule-summary"><div className="stats-grid" data-testid="counts">Groups 18 · Campaigns 22 · Lines connected 1 of 3</div></div></div>
        <section className="day-timeline" aria-label="Day timeline"><div className="card-head">Day timeline</div><div className="timeline-body">Campaign schedule</div></section>
      </section>
    </div>
  </>;
}

createRoot(document.getElementById("root")!).render(<HomeStatusLayout />);
