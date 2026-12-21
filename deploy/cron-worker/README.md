# Console cron worker

A Cloudflare Worker that calls the deployed console on a schedule:

- **Every 5 minutes:** `POST /api/internal/onboarding/sweep`. This takes back the bots of workspaces that never finished setting up (see `src/lib/abandoned-bots.ts`).
- **Every 5 minutes:** `POST /api/internal/subscriptions/reconcile`. This stops expired workspace bots and verifies restarts after manual payment grants. Services and volumes are retained; subscription-managed workspaces are excluded from destructive onboarding cleanup. See [subscriptions](../../docs/subscriptions.md).
- **Every 10 minutes:** `POST /api/internal/fleet/tick`. This moves the fleet rollout on by one step.

It exists because GitHub's scheduled workflows ran hours apart, not every 10 minutes. `.github/workflows/fleet-tick.yml` still runs as a fallback. It is also what emails you when a bot fails its release.

## Deploy

Run these from this folder:

```sh
npx wrangler login
npx wrangler secret put FLEET_TICK_TOKEN   # the same value as the console's FLEET_TICK_TOKEN on Vercel
npx wrangler deploy
```

`CONSOLE_URL` is set in `wrangler.jsonc`. The Worker serves nothing (`workers_dev: false`). To check it, open Workers → genaie-console-cron → Logs in the Cloudflare dashboard. You can also run it locally:

```sh
npx wrangler dev --test-scheduled
curl "http://localhost:8787/__scheduled?cron=*/5+*+*+*+*"
```
