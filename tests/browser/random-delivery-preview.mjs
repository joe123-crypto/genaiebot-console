import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL("../../", import.meta.url));

export async function createRandomDeliveryPreview(port = 0) {
  let revision = 1;
  const receipts = new Map();
  const campaign = (slug, name, extra = {}) => ({ slug, name, enabled: false, storeEnabled: true, cronEnabled: false,
    scheduleStatus: "ready", cron: "", hour: null, minute: null, scheduleMinutes: null, error: null, source: "console", captionCount: 1,
    scheduleEdit: { revision: "a".repeat(64), editable: false, status: "ready", confirmedMinutes: null }, ...extra });
  const campaigns = [campaign("new-campaign", "New campaign"), campaign("another-campaign", "Another campaign"),
    campaign("genaie-booster", "Genaie Booster", { cronEnabled: true }),
    campaign("off-campaign", "Switched-off campaign", { storeEnabled: false }),
    campaign("pending-campaign", "Pending campaign", { scheduleStatus: "pending" })];
  const sync = () => ({ revision: String(revision), state: "live", stale: false, syncedAt: new Date().toISOString() });
  const reading = (view, query = "") => {
    const params = new URLSearchParams(query);
    if (view === "navigation") return { campaignTotal: 24, groupsNeedingReview: 0 };
    if (view === "campaign-clicks") return { totalClicks: 20, todayClicks: 0, todayPartial: false };
    if (view === "campaign") return { campaign: campaigns.find(row => row.slug === params.get("slug")) ?? null, sync: sync() };
    if (view === "campaigns") {
      const term = (params.get("q") ?? "").toLowerCase();
      const rows = campaigns.filter(row => `${row.name} ${row.slug}`.toLowerCase().includes(term));
      return { rows, total: rows.length, nextCursor: null, revision: String(revision), sync: sync() };
    }
    return {};
  };
  const server = await createServer({
    configFile: false, root, cacheDir: `node_modules/.vite-random-delivery-${port}`, plugins: [react(), {
      name: "random-delivery-preview",
      configureServer(vite) {
        vite.middlewares.use("/_next/image", (_req, res) => { res.writeHead(302, { Location: "/logo.png" }); res.end(); });
        vite.middlewares.use("/__preview/runner", async (req, res, next) => {
          try {
            let body = "";
            for await (const chunk of req) body += chunk;
            const input = JSON.parse(body);
            const receipt = receipts.get(input.operationId);
            let result;
            if (receipt) result = receipt.body === body ? receipt.result : { ok: false, detail: "The original request changed." };
            else {
              const change = input.changes?.[0];
              const row = campaigns.find(row => row.slug === change?.slug);
              if (!row || row.cronEnabled || !row.storeEnabled || row.scheduleStatus !== "ready" || change.expectedRevision !== row.scheduleEdit.revision) {
                result = { ok: false, detail: "Campaign is unavailable or already in runner. Refresh the campaign list." };
              } else {
                const minutes = Number(change.time.slice(0, 2)) * 60 + Number(change.time.slice(3));
                result = { ok: true, operationId: input.operationId, entries: [{ ...change, minutes, campaignEnabled: true, confirmed: null,
                  occursOnDate: change.weekdays.includes((new Date(`${input.date}T12:00:00Z`).getUTCDay() + 6) % 7),
                  recurrence: { timezone: input.timezone, weekdays: change.weekdays },
                  scheduleEdit: { revision: "b".repeat(64), editable: true, status: "pending", confirmedMinutes: null } }] };
                row.cronEnabled = true; row.enabled = true; row.scheduleEdit.revision = "b".repeat(64);
                receipts.set(input.operationId, { body, result });
                revision++;
              }
            }
            res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(result));
          } catch (error) { next(error); }
        });
        vite.middlewares.use("/api/live", async (req, res, next) => {
          try {
            let data;
            if (req.method === "POST") {
              let body = "";
              for await (const chunk of req) body += chunk;
              data = { results: JSON.parse(body).requests.map(q => ({ id: q.id, status: 200, data: reading(q.view, q.query) })) };
            } else data = reading(req.url.split("?")[0].slice(1), req.url.split("?")[1]);
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(data));
          } catch (error) { next(error); }
        });
        vite.middlewares.use(async (req, res, next) => {
          if (!new URL(req.url, "http://localhost").pathname.match(/^\/(?:random-delivery-preview)?$/)) return next();
          try {
            const theme = new URL(req.url, "http://localhost").searchParams.get("theme") === "dark" ? "dark" : "light";
            const html = await vite.transformIndexHtml("/random-delivery-preview", `<!doctype html><html data-theme="${theme}"><head><title>Today — Genaie preview</title><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/random-delivery-layout.tsx"></script></body></html>`);
            res.setHeader("Content-Type", "text/html");
            res.end(html);
          } catch (error) { next(error); }
        });
      },
    }], resolve: { alias: [{ find: "@/app/schedule/actions", replacement: `${root}/tests/fixtures/random-runner-actions.ts` },
      { find: "@", replacement: root }] }, define: { "process.env": "{}" },
    server: { host: "127.0.0.1", port, strictPort: true },
  });
  await server.listen();
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = await createRandomDeliveryPreview(3000);
  server.printUrls();
}
