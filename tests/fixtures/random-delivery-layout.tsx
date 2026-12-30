import { createRoot } from "react-dom/client";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { LiveShell } from "@/app/_components/live-shell";
import { PageHead } from "@/app/_components/ui";
import { TimezoneProvider } from "@/app/_components/timezone-context";
import { PageNotice, ConsoleStatusCards } from "@/app/_components/console-status";
import { RandomDeliveryDashboard } from "@/app/schedule/_components/random-delivery-dashboard";
import { ScheduleCounts } from "@/app/schedule/_components/schedule-counts";
import { homeStatus } from "./home-channel-status";
import { randomDelivery } from "../random-delivery-fixture";
import { useRandomRunnerAddition } from "@/app/schedule/_components/use-random-runner-addition";
import "@/app/globals.css";

const params = new URLSearchParams(window.location.search);
const delivery = { ...randomDelivery,
  nextDispatchAt: null,
  balance: { enabled: true, revision: "initial", active: true },
  workload: {
    "whatsapp:default": { assigned: 82, available: true }, "facebook:default": { assigned: 16, available: true },
    "telegram:default": { assigned: 3, available: false }, "telegram:tg-joe_telegram_1": { assigned: 11, available: null },
  },
  counts: { confirmed: 15, pending: 0, deferred: 86, uncertain: 0, failed: 11 },
  byCampaign: {
    "borehole-drilling": { confirmed: 6, deferred: 1 },
    "fluke-ad": { confirmed: 8, deferred: 5, failed: 2 },
    "genaie-booster": { deferred: 73, failed: 5 },
    "temu-affiliate": { confirmed: 1, deferred: 7, failed: 4 },
    ...(params.has("long") ? Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`campaign-${i + 1}-${"long-name".repeat(12)}`, { confirmed: i, deferred: 2 }])) : {}),
  },
  byPlatform: { whatsapp: { confirmed: 8, deferred: 74 }, facebook: { confirmed: 7, deferred: 9 }, telegram: { deferred: 3, failed: 11 } },
  byAccount: { "whatsapp:default": { confirmed: 8, deferred: 74 }, "facebook:default": { confirmed: 7, deferred: 9 }, "telegram:default": { deferred: 3 }, "telegram:tg-joe_telegram_1": { failed: 11 } },
};

function RandomTodayPreview() {
  const runner = useRandomRunnerAddition({ gate: { allowed: true }, data: { date: "2026-12-25", timezone: "Africa/Harare",
    revision: "preview", sync: { revision: "preview", stale: false, state: "live", syncedAt: "2026-12-25T09:00:00Z" }, randomDelivery: delivery } });
  return <><RandomDeliveryDashboard delivery={delivery} action={runner.action} summary={<ScheduleCounts channels={homeStatus()} campaignsToday={0} mode="random" />} />
    {runner.dialog}<ConsoleStatusCards cards={runner.statuses} /></>;
}

createRoot(document.getElementById("root")!).render(<PathnameContext.Provider value="/">
  <TimezoneProvider zone="Africa/Algiers">
    <LiveShell operator={{ name: "Joseph", meta: "Owner" }} homeLayout>
      <PageHead title="Today" meta="The campaign day, planned in Africa/Harare and shown in Africa/Algiers." />
      {params.has("warnings") ? <PageNotice heading="Bot needs attention">Telegram: 11 failed deliveries. Review the channel connection.</PageNotice> : null}
      <RandomTodayPreview />
    </LiveShell>
  </TimezoneProvider>
</PathnameContext.Provider>);
