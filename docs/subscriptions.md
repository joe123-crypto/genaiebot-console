# Manual subscriptions

One subscription covers a workspace and all of its members. New workspaces have
a pending trial until the bot passes readiness checks and is connected. That
transaction records a seven-day trial once; sign-ins, invitations and bot
recreation never reset it. A paid grant adds days after the latest of now, the
trial end or the current paid-through date. Revocation overrides trial and paid
access until another grant is recorded.

The `/subscription` page shows dates in the user's display timezone. Its contact
links prepare a message containing the workspace ID for
`munemojoseph332@gmail.com`, WhatsApp `+213563719936`, or WhatsApp
`+263785632943`. Opening or sending a message does not activate a subscription.
The developer confirms payment outside the app and records a grant using the CLI.
There is no payment gateway, automatic charge, price catalogue or usage billing.

## Admin account exemption

Set `ADMIN_ACCOUNT_EMAIL=your-google-account@gmail.com` in the console server's
environment, then restart or redeploy. This must be the verified Firebase/Google
account email. Workspaces owned by that account have no trial or subscription
deadline, including access for teammates. The background worker keeps their bots
running and retries restarting any bot previously suspended for subscription
expiry. Existing subscription records are preserved, so removing or changing the
setting restores their normal expiry rules.

The exemption follows verified account identity and workspace ownership. A member
with the ordinary workspace admin role does not become exempt, and joining
someone else's workspace does not exempt that workspace. Profile or registry
email fields cannot grant exemption. Account aliases are resolved using the same
two-sided linked-sign-in checks as authentication. An unset or unknown email
grants no exemption. Firebase lookup outages leave reconciliation pending instead
of risking suspension of an admin workspace. Resource identity checks, membership
permissions, send-safety settings and external provider quotas continue to apply.

## Developer commands

Use the same server credentials as the existing workspace administration tool.
Every mutation defaults to a preview; add `--write` to apply it.

```sh
node --env-file=.env.local scripts/workspace-admin.mjs subscription status --workspace <id>
node --env-file=.env.local scripts/workspace-admin.mjs subscription grant --workspace <id> --days 30 --reference <unique-payment-reference>
node --env-file=.env.local scripts/workspace-admin.mjs subscription grant --workspace <id> --days 30 --reference <unique-payment-reference> --write
node --env-file=.env.local scripts/workspace-admin.mjs subscription revoke --workspace <id> --reason "Payment reversed" --write
node --env-file=.env.local scripts/workspace-admin.mjs subscription reconcile --workspace <id> --write
```

Days must be whole numbers between 1 and 3650. Payment references are globally
unique: a repeated reference cannot grant more days, even in another workspace.
A repeated reference with a different duration is refused. Each workspace keeps
before/after audit events under `subscriptionEvents`. The root
`consoleSubscriptionPayments` collection keeps minimal hashed-reference receipts
(workspace ID, duration and timestamp) to prevent reusing a payment reference
after account deletion; it contains no email, raw reference or card information.
All subscription and receipt writes require server administration credentials;
Firebase client rules must deny client writes to these collections and fields,
as they already must for the workspace registry.

Set `CONSOLE_URL` to the deployed console's HTTPS origin and `FLEET_TICK_TOKEN`
to the existing scheduler secret to attempt bot reconciliation immediately after
a grant or revocation. Without them, the payment is still recorded and the
scheduled worker handles the bot. If a restart fails, do not invent a second
payment reference: the grant remains valid. Use `subscription status` and
`subscription reconcile` to inspect and retry the separate bot operation.

## Enrolling existing workspaces

Deploy the console and updated Cloudflare cron worker first. Keep the existing
Railway provisioning settings configured, including the template service ID.
The new code manages new workspaces automatically; existing records without a
subscription remain unchanged until this explicit migration.

```sh
node --env-file=.env.local scripts/workspace-admin.mjs subscription migrate
node --env-file=.env.local scripts/workspace-admin.mjs subscription migrate --write
```

The migration verifies bot identity before writing. It records one rollout
timestamp in `consoleSubscriptions/rollout`, and gives existing bots seven days
from that timestamp. An optional `--start-at <ISO-timestamp>` selects the initial
epoch; once recorded it cannot change. Rerunning a partial migration uses that
same epoch and never extends a recorded trial. Workspaces without bots are left
pending until readiness.

Console-created bots already have Railway service IDs. Manually connected bots
must first receive an explicit mapping:

```sh
node --env-file=.env.local scripts/workspace-admin.mjs subscription map --workspace <id> --service <railway-service-id>
node --env-file=.env.local scripts/workspace-admin.mjs subscription map --workspace <id> --service <railway-service-id> --write
```

Mapping verifies the configured Railway project and environment, the service's
`GENAIE_WORKSPACE_ID`, and the connected bot's authenticated workspace handshake.
The template service is never eligible. The console never derives a service ID
from a hostname. A manually connected new bot can also be enrolled by providing
`--service <railway-service-id>` to `connect-bot`; its trial starts on that verified
connection. Without a mapping, `connect-bot` reports that enrollment is pending.

## Expiry, suspension and recovery

Page and API checks use server time and fresh workspace membership. At expiry,
normal console pages redirect to `/subscription`; direct bot reads, writes,
provisioning and caption AI are refused. Account settings, deletion, sign-out and
developer contact remain accessible. Already-open pages navigate to the
subscription screen at their deadline.

The Cloudflare worker calls `POST /api/internal/subscriptions/reconcile` every
five minutes, independently of browser activity. The GitHub fleet workflow calls
it as a fallback. It requires `FLEET_TICK_TOKEN`; a Firebase browser session cannot
invoke it. Failures return 503 and are logged, so the next run retries them.
Pending work is processed oldest-check-first in bounded batches. A backlog,
provider outage or held operation lease can delay bot shutdown beyond five
minutes; the screen does not claim suspension until Railway confirms it.

The worker cancels queued deployments and stops live deployments, retaining the
service, domain, volume, campaign data and account sessions. Storage may still
incur hosting charges. Subscription-managed workspaces bypass destructive
abandonment cleanup. Normal explicit account deletion still removes their data.

Renewal deploys the existing service with its existing volume and image. It waits
for hosting success and the workspace-authenticated bot and account-control
readiness checks before reporting the restart verified. It does not change
campaign/channel pause settings or call any campaign-run/catch-up endpoint.
The companion bot's documented recurring scheduler does not automatically replay
missed campaigns on deployment. Deploy a compatible current bot image and verify
that behavior with the test below before production rollout.

Provisioning, releases, deletion and subscription reconciliation use workspace
transaction leases to avoid racing remote mutations. Expired bots are excluded
from fleet releases, including rollback attempts; interrupted release attempts
are cleared when suspending. Ambiguous restart responses are reconciled by
listing deployments, with a ten-minute delay before retrying a missing deployment.

## Verification before production rollout

Automated checks:

```sh
npm run typecheck
npm test
npm run build
node --test tests/browser/subscription-layout.mjs
```

Use an isolated test workspace and bot for live verification:

1. Create its bot, complete readiness, and note the trial dates and linked
   account state. Confirm the contact message contains its workspace ID.
2. Revoke its subscription with a test-only reason and `--write`. Confirm normal
   pages and direct APIs refuse access; subscription, account and deletion pages
   remain accessible. Confirm the cron stops all running/queued deployments.
3. Check that the service, volume, sessions, campaign documents and operator pause
   settings remain. Verify a scheduled occurrence while stopped sends nothing.
4. Grant 30 days using a unique test reference. Confirm the existing service
   restarts, readiness is verified, linked accounts return, operator-paused
   channels remain paused, and missed campaigns are not replayed.
5. Repeat the same grant reference and confirm the paid-through date is unchanged.
   Trigger reconciliation again to verify idempotence. Inspect logs for pending
   operations before enrolling production workspaces.

The automated suite uses fake hosting and Firestore; it does not stop a live bot
or prove that deployment credentials are configured correctly.
