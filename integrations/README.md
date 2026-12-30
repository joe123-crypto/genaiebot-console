# WhatsApp pairing on slow connections

`genaebot-whatsapp-slow-network.patch` targets companion bot commit `2469226`.
It preserves pairing sessions after temporary gateway/status failures and keeps
the confirmed scan while activation finishes. A running channel is not reported
as connected until live status confirms it. Lost login/start acknowledgements
are reconciled without generating a replacement QR or replaying an uncertain
start. Native expiry and explicit login failures remain terminal; the native
three-minute QR lifetime is unchanged.

The persistent account-control process owns a bounded pairing worker. Browser
status reads return its latest result and do not drive gateway operations.
Worker ticks and account actions share an exclusive operation guard; busy actions
retain the existing 409 response. Closing the browser leaves the worker active.
After acceptance, activation gets a fixed five-minute deadline, without extending
the QR lifetime. Temporary worker failures retry after four, eight, then fifteen
seconds; success restores two seconds. Completion, failure, expiry, and controller
shutdown cancel scheduled work. Gateway transport settings remain unchanged.

QR sockets also request a Web client revision checked within thirty seconds.
Established-account reconnects retain the six-hour cache, and failed revision
lookups retain the separate one-minute retry delay. This prevents a newly scanned
QR from using an hours-old revision after WhatsApp rolls out another version.
The affected +263 account still needs a successful controlled retry to confirm
its incident is resolved.

The patch also adds private conditional status reads: an unchanged snapshot
returns bodyless HTTP 304 with the same opaque ETag after authentication. Every
QR, activation-deadline or terminal-state change still returns the complete
session. Older consoles receive HTTP 200 as before. The updated console retains
its current QR in memory and independently rechecks fresh creator ownership.
The 42-read/six-QR HTTP regression verifies over 80% fewer response-body bytes.

Initial native QR login now has bounded, sanitized stage diagnostics, numeric
close codes, effective Web/transport versions and replacement socket generations.
The console bridge adds activation diagnostics. Audit records use the existing
fourteen-day retention and daily cap and never contain QR contents or credentials.
The pinned adapter already disables full-history sync; transport settings and
native retry limits remain unchanged. A coordinated +263 scan after an authorized
rollout is required to identify the remaining login failure and validate its fix.

Deploy this bot change before releasing the console update. The public session
shape is unchanged: `waiting` with a null QR means activation is finishing.
`expiresAt` then reports the activation deadline. The console reserves session
ownership through the maximum eight-minute attempt before the browser can leave.
Observed terminal failures release that reservation.

```sh
git apply --check /path/to/genaiebot_console/integrations/genaebot-whatsapp-slow-network.patch
git apply /path/to/genaiebot_console/integrations/genaebot-whatsapp-slow-network.patch
node --test workspace/lib/console_accounts.test.mjs
python3 deploy/test_console_accounts.py
node --test deploy/railway/whatsapp-pairing-audit.test.mjs
python3 deploy/test_console_api.py
```

Regression tests cover late scans, fixed deadlines, temporary failures, delayed
sockets, lost acknowledgements, concurrency, and shutdown. A process-level bridge
test verifies completion without browser polls. A real phone on a slow connection is still required
to verify the reported WhatsApp loading screen end to end.

# Workload balancing

`genaebot-workload-balancing.patch` is the companion bot change based on
`d17b03b`. Skip the patch when the bot already includes
[the upstream implementation](https://github.com/joe123-crypto/project_genaebot/pull/270).
Deploy the bot first and keep its existing SQLite volume. Verify the change offline
with `python3 deploy/test_random_delivery.py` before rolling out the console.

The switch requires `writes.randomDelivery.balance`, the editable setting
`random_delivery_balance_enabled` and active Random Delivery. Submit its own
`balance.revision` as `expectedRevision`. Turning Random Delivery off preserves
the saved preference. The default is off. The worker reports its last applied
value as `balance.active` and publishes assigned counts and route availability
in `workload`, keyed like `byAccount`. Stale route information is unknown.
Older bots retain the existing dashboard and mode control.

In a test workspace, compare the Accounts tab to queue counts with balancing off,
then on. Check that a change preserves scheduled opportunities and in-flight claims.
Disable the preference to restore the original ordering. No migration or extra
Firestore poll is required.

# Random delivery across platforms

`genaebot-random-delivery.patch` targets companion bot commit
`cbe79f2` (the shared display index, spread delivery, and WhatsApp/Facebook/Telegram
senders). Apply it to that revision or a descendant after resolving overlapping
changes. Its tests exercise actual channel adapters with mocked transports.

```sh
git apply --check /path/to/genaiebot_console/integrations/genaebot-random-delivery.patch
git apply /path/to/genaiebot_console/integrations/genaebot-random-delivery.patch
python3 -m pip install -r deploy/railway/requirements-console.txt
python3 deploy/test_random_delivery.py
python3 deploy/test_campaign_delivery.py
node --test deploy/railway/random-delivery.test.mjs workspace/lib/facebook_groups.test.mjs workspace/lib/telegram_groups.test.mjs
./deploy/ci-check.sh
```

Deploy the bot first, then this console. Leave the feature disabled until a test
workspace verifies the full recurrence cycle, an immediate enable/disable,
restart recovery, account loss, a campaign pause, and the 22:00 boundary. Existing
volume and caps remain authoritative; an unscheduled campaign gains no work.

The feature is off when `settings/defaults.random_delivery_enabled` is absent or
false. Enable it under **Settings → Delivery → Random delivery**. The window is
05:00–22:00 Africa/Harare, independent of an operator's display timezone. A
30-minute minimum cooldown covers the same platform/destination across campaigns
and accounts. Existing account assignments, channel quotas, pacing, pauses, skips,
rotation and supported failover remain in force. WhatsApp entries retain separate
send identities; Facebook and Telegram retain their once-per-campaign/destination
per-day rule. No media, captions, links, or variant-selection rules change.

The writer accepts `expectedRevision` alongside the ordinary `fields` and `actor`
for this setting. Its first revision is `initial`; subsequent changes return a
32-character opaque revision in `randomDelivery.revision`. A stale revision is
409. The bot advertises `writes.randomDelivery: {version: 1, edit: true, channels:
["whatsapp", "facebook", "telegram"]}` and the editable setting field. Both are
required in addition to existing write permissions. `GENAIE_GROUP_ACTIONS=0`
refuses activation because deadline-bound WhatsApp sends need the live worker.

Configuration, campaign, and schedule responses expose desired/effective mode,
transition status, the window, next dispatch estimate, and outcome counts by
campaign, platform and account. In random mode, Today shows delivery totals and
tabbed breakdowns. **Add campaign** creates a first recurring run using the
existing schedule-entry writer and `scheduleEditing.weekdays` capability. Its
required **Time in normal mode** is ignored by random dispatch and retained for
fixed scheduling. Fresh campaign state and schedule revisions prevent duplicate
runner enrollment; uncertain submissions replay the original operation receipt.
The original timeline and its controls return in fixed mode. Per-campaign spread
settings are retained for fixed scheduling. No new backend API or schema is needed.

The supervised sender child uses only the runtime read credential and the
existing shared index; it never starts another stream or receives the console's
write key. Every submission performs live scoped validation. Queue SQLite state
is private and workspace-scoped under `$OPENCLAW_STATE_DIR/runtime/random-delivery`.
Claims recover after process death; submitted/uncertain work never becomes
pending. Recovery conservatively cools an account while an old provider action
could still be finishing. A destination with an uncertain submission is held
through the rest of its sending window. Old queue history is retained for 30 days.
An unknown settings commit fences both modes until live validation confirms it.

Random WhatsApp delivery bypasses the gateway's deferred send queue and submits
through the existing live-socket action worker with a durable duplicate barrier
and absolute expiry. Facebook and Telegram enforce expiry at their final send
steps, including Telegram's permitted retry. In-flight submissions can finish
and report after cutoff. Unsent work is deferred without catch-up or carryover.

Enabling immediately plans the remaining eligible work inside the remaining
window, accounting for existing receipts and destination cooldowns. Additions and
removals update today's pool. Disabling immediately stops new random claims and
allows only future fixed runs; past fixed times are never replayed. Preserve the
runtime volume when rolling back. Disable the feature first and roll the console
back before removing backend support; retain duplicate receipts for today's
submitted and uncertain ads.

# Window-based posting trial

`genaebot-spread-delivery.patch` targets companion bot commit
`e080c9e4fb31380e2e28a4689c972a7de9c2fc32`. The implementation is also available
in the isolated local branch `codex/spread-delivery` at
`/tmp/genaebot-spread-delivery`.

```sh
git apply --check /path/to/genaiebot_console/integrations/genaebot-spread-delivery.patch
git apply /path/to/genaiebot_console/integrations/genaebot-spread-delivery.patch
python3 deploy/test_campaign_delivery.py
PYTHONPATH=workspace/lib python3 workspace/lib/test_console_live.py
./deploy/ci-check.sh
```

The existing console runtime requirement, `google-cloud-firestore`, must be
installed for the full live-view tests. Deploy the bot through its validated
release pipeline first, then deploy the console. No campaign is opted in by a
deployment. The control requires both `spreadDelivery: {version: 1, edit: true}`
and `campaigns.deliveryMode` in the editable fields, plus the existing workspace
write gates.

The campaign field is `deliveryMode: "standard" | "spread"`; absence means
`standard`. A mode change atomically updates its timeout and marks scheduling
pending until the gateway jobs are reconciled. The new setting applies to
unplanned occurrences; persisted plans retain their original window and order.
The planner measures competition against nominal overlapping windows, avoiding
unbounded expansion on overloaded recurring schedules. It computes at least
one hour or twice the existing worst-case estimate, including shared-line
workload. Actual dispatch arbitration and deferral remain authoritative when
config or routing changes after planning.

Each occurrence has a durable shuffled plan in a workspace-scoped SQLite store
under the Firestore runtime directory. Pacing locks are per WhatsApp line and
cover all campaign dispatches, including standard campaigns that share a trial
line. The runner rechecks live campaign/group eligibility, roster presence,
recovery state, connectivity and caps before sending. Pauses and expiry defer
untouched targets. A known failure can be retried within the same window;
confirmed, queued and uncertain submissions are never automatically repeated.
Conversation replies are outside this coordinator.

Schedule rows expose `deliveryMode` and an optional `delivery` object containing
the occurrence, window timestamps and seconds, line workload, estimated finish
by line, pending/deferred/uncertain counts and a capacity warning. Preview reads
use the runtime planner and never create a delivery store or submit work.
Plan and attempt records persist across restarts. Attempt telemetry includes
standard sends so it can establish a baseline before enabling the trial.

Collect a full recurrence cycle with every campaign still in standard mode,
then opt selected campaigns in under **Posting pace** and collect the same
length of time. Run these read-only commands inside the bot container, using
explicit timezone offsets and the actual periods collected:

```sh
python3 workspace/bin/campaign-delivery-report --from "$BASELINE_START" --to "$BASELINE_END" > baseline.json
python3 workspace/bin/campaign-delivery-report --from "$TRIAL_START" --to "$TRIAL_END" > trial.json
```

Compare confirmed and queued counts, uncertain outcomes, deferrals, minimum
gaps, mean per-occurrence delivery spread and longest continuous activity.
Reports group attempts by line, mode and whether shared pacing applied. They
contain no captions or group identifiers. A seven-day synthetic baseline/trial
comparison is tested; a production comparison requires actual elapsed cycles.
Disable spread delivery to return future unplanned occurrences to standard
behavior. Roll the console back before removing backend support.

# Joining WhatsApp groups

`genaebot-group-join.patch` targets companion bot commit **`6cae3de`**. It adds
`POST /internal/console/groups/join`, the `console-group-join` bridge and a join
operation on the existing per-line live-socket worker. The console enables
**Join group** only when `context.actions.joinGroup` is reported. Joining needs
Groups write access and `CONSOLE_WRITES=1`; it does not need a Firestore write
key. `GENAIE_GROUP_ACTIONS=0` disables the backend operation.

Apply and deploy the bot changes before deploying the console:

```sh
git apply --check /path/to/genaiebot_console/integrations/genaebot-group-join.patch
git apply /path/to/genaiebot_console/integrations/genaebot-group-join.patch
python3 deploy/test_console_group_join.py
node --test deploy/railway/whatsapp-group-join.test.mjs deploy/railway/whatsapp-group-actions.test.mjs
```

Requests contain `account`, `inviteLink`, `requestId` and `actor`. Only HTTPS
`chat.whatsapp.com` group invitations are accepted; JIDs are not join credentials.
The API rechecks live line status, and the socket worker checks connection,
current ownership and enabled configuration before sending the invitation.
Receipts distinguish submitted, already-member and unconfirmed outcomes. A
returned group JID never implies confirmed membership or admin approval.

No group rows, campaign assignments or discovery entries are written. The
normal discovery process adds a group only after membership is granted; its
existing cadence is unchanged. Joining a group using a second line does not
rewrite its configured campaign line. No pending-request dashboard is added.

The queue expires unstarted requests after 20 seconds. A provider timeout is
unconfirmed; repeated request IDs reuse the existing receipt rather than
resubmitting. In-flight attempts for the same line and invitation are shared.
Audit entries in `$OPENCLAW_STATE_DIR/logs/group-joins.jsonl` contain the actor,
line, request ID and outcome, without invitation codes or credentials.

After rollout, use an authorized test invitation to verify the selected line
requests membership. Verify an approval-required group is absent until granted
and discovered, and that existing campaign assignments do not change. Rolling
back the bot removes the capability and leaves the console control disabled.

# Bot support for caption editing

The console's caption editor needs the bot's config writer, read bridge and
broadcast engine to agree on the same campaign copy. The companion
`genaebot-caption-variants.patch` contains those changes and six integration tests.
It is based on genaebot commit `31d2302` (`claude/console-write-api`), which provides
the validated, audited Firestore writer and its HTTP config route.

Apply it to a checkout containing that writer:

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-caption-variants.patch
git apply /path/to/genaiebot_console/integrations/genaebot-caption-variants.patch
python3 workspace/lib/test_campaign_captions.py
python3 workspace/lib/test_operator_writer.py
python3 workspace/lib/test_operator_config.py
python3 workspace/lib/test_promo_config.py
python3 deploy/test_console_read.py
```

Deploy the bot update with its existing Firestore write credentials and
`GENAIE_CONFIG_SOURCE=firestore`. Writes go to the workspace's own bot, the
same one the reads use (`POST /internal/console/config/campaigns/<slug>`). Set
`CONSOLE_WRITES=1` to show editing controls. Local development uses the same
JSON request on `console-write` stdin when no remote write URL is configured.

The request is `{ "fields": { "captions": ["caption template", "another"] },
"actor": "operator name" }`. The bot validates nonblank strings and request size,
retains the rest of the campaign document, and commits the edit and audit record
together. Campaign lists, previews, snapshots and future sends all read the
override. Campaigns without an override retain their shipped copy. File and
shadow modes retain shipped copy and refuse caption writes, so a successful save
cannot promise a change that posting will ignore.

The console retains drafts across refreshes and failures and checks the current
caption list before writing to detect stale edits. This check is not an atomic
compare-and-swap; simultaneous operator saves still follow the existing config
writer's last-write behavior.

## Group activity and member counts

The paired `genaebot` change adds `deploy/railway/whatsapp-group-activity.mjs`,
socket lifecycle integration, member totals in the hourly group inventory, and
`workspace/lib/group_metrics.py` in the console read bridge. The Docker image
must include the new collector module alongside the existing discovery module.

The existing Groups API gains optional `metrics` on each configured and
discovered group:

```json
{
  "dailyMessageCount": 120,
  "windowStart": "2026-11-08T10:00:00.000Z",
  "asOf": "2026-11-09T10:00:00.000Z",
  "coverage": "partial",
  "memberCount": 256,
  "memberCountObservedAt": "2026-11-09T09:00:00.000Z"
}
```

Counts and member observations can independently be `null`. Coverage is
`complete`, `partial`, or `unavailable`. `asOf` is the live observation cutoff,
even when the API's `date` requests a historical campaign plan. Member totals
include every member WhatsApp reports, including bot accounts.

The collector observes original incoming text/media on existing sockets before
reply filters, deduplicates across accounts and reconnects, and excludes bot
posts, protocol events, edits, reactions, and history synchronization. It keeps
message IDs, group IDs, timestamps and hashed sender identities for 48 hours in
`$OPENCLAW_STATE_DIR/runtime/whatsapp-activity.sqlite`; it stores no message
content or member lists. A 30-second heartbeat records coverage. An unclean
disconnect becomes detectable within 90 seconds. Collection/storage failures
never reject into WhatsApp handling. The bridge opens the database read-only.

Deploy the bot update **first**, then this console. Do not backfill history:
initial counts are partial until a full rolling day has been observed. An older
bot safely displays `—`. `GENAIE_GROUP_ACTIVITY=0` stops new activity collection;
`GENAIE_GROUP_DISCOVERY=0` independently pauses metadata scans. Existing saved
observations remain available with their coverage and timestamps.

Validate the bot with its collector/discovery/health tests, pinned WhatsApp
adapter compatibility test, `workspace/lib/test_group_metrics.py`,
`workspace/lib/test_group_discovery.py`, and `deploy/test_console_read.py`.
Validate the console with `npm test`, `npm run typecheck`, and `npm run build`.

## Campaign creation

`genaebot-campaign-creation.patch` is based on genaebot commit `5728af9`.
It includes caption override support; **do not also apply the older caption
patch**. Apply to a clean isolated checkout containing that revision:

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-campaign-creation.patch
git apply /path/to/genaiebot_console/integrations/genaebot-campaign-creation.patch
python3 workspace/lib/test_console_campaigns.py
python3 workspace/lib/test_operator_config.py
python3 workspace/lib/test_operator_writer.py
python3 workspace/lib/test_promo_broadcast.py
python3 workspace/lib/test_promo_config.py
python3 deploy/test_console_read.py
python3 deploy/test_console_write_api.py
python3 deploy/test_console_campaign_api.py
```

Deploy the bot first, with `GENAIE_CONFIG_SOURCE=firestore`,
`GENAIE_AD_ASSETS_SOURCE=r2`, `GENAIE_AD_ASSETS_BASE_URL` pointing at the existing
public image origin, and its existing `GCP_SERVICE_ACCOUNT_WRITE_B64` supplied
only to the console API. The new scripts are staged with `workspace/bin` and
`workspace/lib`; there is no generated per-campaign code or manual installer.

Deployment alone does not switch image storage. If overview reports
`campaignCreation.create=true`, `scheduling=true`, and `images=false`, the bot
update is present but its R2 image configuration is unavailable. Set the bot's
`GENAIE_AD_ASSETS_SOURCE=r2` and `GENAIE_AD_ASSETS_BASE_URL` to the existing
bucket's public HTTPS origin. These bot settings are separate from the console's
four upload credentials below; both must be configured for creation.

The authenticated `POST /internal/console/campaigns/create` route accepts the
`NewCampaign` shape in `src/domains/campaign-create.ts`, plus server-assigned
`actor`. `requestId` is stable across retries. Success reports `slug` and
`scheduling: ready|pending`. Campaign, selected groups, asset index, creation
receipt and audit are committed in one Firestore transaction. Concurrent edits
cause a transaction conflict, preserving the other edit. A repeated request
returns the existing campaign; a changed payload using that receipt is refused.

The console signs five-minute immutable R2 PUT URLs using `R2_ACCOUNT_ID`,
`R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY`. Configure these only
on the console server, using a bucket-scoped object-write token. The bot needs
no R2 write credentials. Set bucket CORS for the console's exact origin(s),
including local development origins when needed:

```json
[{
  "AllowedOrigins": ["https://YOUR-CONSOLE-HOST"],
  "AllowedMethods": ["PUT"],
  "AllowedHeaders": ["Content-Type", "If-None-Match", "x-amz-*"],
  "ExposeHeaders": ["ETag"],
  "MaxAgeSeconds": 300
}]
```

Each JPEG/PNG is at most 6 MiB; at most 20 pictures and 100 groups are accepted
per campaign. Files go directly to
`workspaces/<workspace>/campaigns/<slug>/<sha256>.<ext>`, the prefix the bot
reports as `keyPrefix`. Before creating
an index entry, the bot downloads from its configured asset origin and checks
magic bytes, length and SHA-256. An interrupted upload creates no campaign or
index entry. Unreferenced immutable objects from abandoned forms are harmless
and may be removed manually after confirming no asset document references them;
do not apply a blanket expiry to the `workspaces/` prefix (or the older `ads/`
and `w/` ones).

The console API reconciles desired gateway schedules at startup and every
minute. Job names are stable (`console-<slug>-promo`), a volume lock serializes
reconciliation, and a read-back verifies schedule, timezone, command, timeout,
and enablement. Jobs are initially added disabled. A lost acknowledgement is
recovered by finding the existing named job, never by running it immediately.
Pending schedules are visible and retried after API/gateway restart. A pending
campaign cannot post or consume cap turns until reconciled. Existing enable
controls continue to gate runs immediately; job enablement follows during the
next reconciliation. Existing standby checks recognize the `-promo` suffix.

The shared runner uses one resolved config and the campaign's timezone/date;
it reuses caption and picture rotation, weekly restrictions, caps, connectivity
checks, spacing and the per-group sent receipt. A process lock prevents duplicate
simultaneous invocations. Missing verified pictures fail before any send. Existing
manifest campaigns retain their scripts, assets and schedule ownership. Repo
asset mirror tooling excludes console-owned campaign assets from repo parity
and replacement operations.

After deploying both sides, verify `overview.writes.campaignCreation` reports
all capabilities, create a campaign with Enabled off, inspect its pictures,
caption preview, two-line group assignments and disabled gateway job, then
explicitly enable it if desired. This change does not deploy or send test adverts.

## Leaving a group and clearing its records

The Groups screen's delete dialog can also take the bot's number out of the
WhatsApp group and forget what the bot stored about it. Both need the companion
`genaebot` change on branch `claude/group-leave-actions`.

That change adds `deploy/railway/whatsapp-group-actions.mjs`, injected into the
channel monitor by `whatsapp-lid-loader.mjs` beside the group inventory, which
is the only place a live Baileys socket is in reach — the gateway exposes no RPC
for leaving a group and a second process cannot borrow an account's socket. It
also adds `workspace/bin/console-group-action`, `workspace/lib/group_cleanup.py`
and the route:

```
POST /internal/console/groups/<urlencoded jid>/actions
     {"leave": true, "clearRecords": true, "account": "ads", "actor": "operator name"}
```

behind the same bearer token as the config route. It needs **no Firestore write
key**: neither action writes a document. The console therefore gates these
controls on a new, separate capability rather than on `overview.writes`:

```json
"actions": { "leaveGroup": true, "clearRecords": true }
```

Absent on an older bot, which the console reads as "cannot" and shows the boxes
disabled with the reason. `GENAIE_GROUP_ACTIONS=0` switches the surface off at
both ends.

A leave is queued at
`$OPENCLAW_STATE_DIR/runtime/whatsapp-group-actions/<accountId>/requests/<uuid>.json`
and answered in `results/`; the group ID never becomes a filename. A successful
leave prunes the group from that account's discovery inventory, through the
discovery module itself so the write is ordered against a scan in flight. An
answer that does not arrive within the bridge's 25-second wait comes back as
unconfirmed, and the request stays queued for a reconnecting account.

Deploy the bot update first, then this console. Validate the bot with
`./deploy/ci-check.sh` and the adapter-pinned integration tests; validate the
console with `npm test`, `npm run typecheck` and `npm run build`.

## Removing an Unassigned group

Deploy the companion bot with `actions.removeDiscovery` before the console
update. The console sends the row's `lastSeenAt` to
`POST /internal/console/groups/<urlencoded jid>/remove-discovery` as
`{"observedThrough": "..."}`. The route uses the group actions switch
and the console write bearer token. It saves the cutoff under
`$OPENCLAW_STATE_DIR/runtime/whatsapp-group-removals/` on the persistent volume.
Both discovery views respect it, including when automatic scans are paused.

## Firestore scoped reads and group batches

`genaebot-firestore-scoped-reads.patch` applies to genaebot
`a06fbf5855a5317ebad3d38bad2795d5b81bd463`. It extends the existing console display
cache and quota-error handling with targeted campaign/group/asset queries, sidebar
aggregations, transactional group batches, and scheduler read/write reductions.
It requires no Firestore data migration or new composite indexes; targeting uses
the existing single-field array index on `groups.promos`.

Deploy this backend update before the console. Narrow-route and batch fallbacks
support earlier bots that already accept the `fresh=1` save-read contract. Save
checks against older bots may require this patch; they never silently accept
cached data in place of an explicitly requested live read.

From a clean bot checkout at that revision:

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-firestore-scoped-reads.patch
git apply /path/to/genaiebot_console/integrations/genaebot-firestore-scoped-reads.patch
bash deploy/ci-check.sh
```

For newer bot revisions, run the patch check first and reconcile any overlapping
cache changes before applying it.

Healthy display configuration is cached for 180 seconds, leaving room for the
30-second API cache and 60-second polling interval within a five-minute display
freshness budget. Failed refreshes wait at least 300 seconds. Writers and campaign
runs use live reads, and outage snapshots retain the existing age limit. Cache
invalidation covers attempted/uncertain mutations and overlapping old reads.

The route contract and read/write budgets are covered by the bot's
`test_scoped_reads.py`, `test_console_config.py`, `test_scoped_console_api.py` and
existing regression suites. Console tests cover the narrow API routes, old-bot
fallback, lazy group choices, saved draft lookups, atomic batch application, and
protection against reusing a pre-save read after a mutation.

## Campaign deletion

`genaebot-campaign-deletion.patch` is based on **genaebot `44cc6a3`**. That
revision already includes campaign creation, caption overrides and campaign conversion. Apply this
patch to that base or check it against a newer checkout; do not reapply the older
creation/caption patches on top.

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-campaign-deletion.patch
git apply /path/to/genaiebot_console/integrations/genaebot-campaign-deletion.patch
python3 workspace/lib/test_campaign_deletion.py
python3 workspace/lib/test_operator_config.py
python3 workspace/lib/test_operator_writer.py
python3 workspace/lib/test_console_campaigns.py
python3 workspace/lib/test_console_config.py
python3 workspace/lib/test_scoped_reads.py
python3 deploy/test_scoped_console_api.py
python3 deploy/test_console_read.py
python3 deploy/test_console_campaign_api.py
python3 deploy/test_console_write_api.py
python3 deploy/test_promo_cron_reinstall.py
python3 deploy/test_ad_assets_deploy.py
python3 deploy/test_r2_sigv4.py
PROMO_START_JITTER_SECONDS=0 python3 -m pytest -q workspace/lib/test_promo_broadcast.py workspace/lib/test_promo_config.py workspace/lib/test_ad_assets.py deploy/test_upload_ad_image.py deploy/test_operator_config_parity.py
```

Deploy the **bot first**, then the console. In addition to the existing console
API bearer token and Firestore write key, configure these on the bot service:

- `GENAIE_CAMPAIGN_DELETION=1` and `GENAIE_CONFIG_SOURCE=firestore`.
- `GENAIE_AD_ASSETS_SOURCE=r2` and the existing `GENAIE_AD_ASSETS_BASE_URL`.
- `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, using
  object-deletion permission scoped to the same bucket the live asset index uses.

The entrypoint passes the R2 credentials only to the console API process, then
removes them before starting the gateway. Broadcast runners retain only their
read-only Firestore key and public picture access. The Docker image bakes the
existing SigV4 helper beside the manifest; the workspace staging rules already
carry the new retirement module and installer check. `CONSOLE_WRITES=1` remains
required on the console. An older bot, file/shadow mode, missing R2 configuration
or a disabled retirement flag leaves the trash action unavailable.

The authenticated route is:

```
POST /internal/console/campaigns/<slug>/delete
{"actor":"operator name"}
```

Local development sends `{"delete":"<slug>","actor":"operator name"}` to
`workspace/bin/console-campaign-create` on stdin. Acceptance returns
`{"ok":true,"slug":"<slug>","name":"Campaign","cleanup":"pending"}`;
repeated requests return the current status, including `complete`. Picture keys,
file paths, commands and cleanup options cannot be supplied by the browser.
Overview adds `deletedCampaigns: string[]` so fresh upload signing refuses retired
IDs. The campaigns read payload adds `deletions: [{slug,name,cleanup,detail?}]` and
write capabilities add `campaignDeletion: {delete,reason?}`.

Acceptance transactionally replaces the active campaign with a minimal
`deleted:true, enabled:false` marker and writes both an audit snapshot and a
`campaign_deletions/<slug>` cleanup receipt. Built-in declarations remain in the
repository, but their deletion markers take precedence. The ID cannot be reused.
Deletion and cleanup fence the shared config cache and navigation summaries;
strict quota error metadata and scoped/batch read and write behavior are retained.
Readers remove retired definitions and assignment references **before** validation
and cap calculation, so incomplete cleanup does not quarantine otherwise healthy
groups. Live group/campaign edits use transactions that conflict with retirement.

The startup worker wakes immediately after a deletion and retries pending cleanup
every minute (retaining the existing idle schedule and failure backoff). It verifies and removes owned gateway jobs (including
known legacy names), cleans each affected group with an audited transaction,
removes asset documents, deletes exclusive exact R2 keys, and removes that
campaign's cache directory. Shared objects stay. Failures leave the receipt
pending, with a sanitized reason, and retry on later runs. Already-complete
receipts continue to suppress jobs accidentally reintroduced by old installers.

A shared per-campaign lock orders message submissions and cache fills against
deletion. Each submission checks the live campaign document with the runner's
read key. Once deletion commits, no remaining group may begin a send. A message
already being submitted can finish before the marker commits; a timeout waiting
for that boundary is an unknown outcome and can be retried safely.

Cron installers and the drift checker consult live retirement state and refuse
installation if it cannot be verified. Asset tools skip retired campaigns,
preserve their committed mirror entries, and reserve upload keys in durable
`campaign_asset_uploads` receipts before PUTs. Cleanup waits for an upload to
finish or its bounded lease to expire, recovering even an uploader that died
before indexing. Picture cleanup also waits ten minutes after acceptance for
previously signed five-minute browser PUT URLs to expire; schedules and group
assignments are cleaned immediately. Config reseeding refuses to overwrite a store with retirement
markers. Source picture files, Git history and existing images are unchanged.

**Compatibility:** keep retirement protection enabled after the first deletion.
While enabled, config reads and sends fail closed when live Firestore cannot be
checked; the old targeting snapshot is no longer an acceptable fallback because
it may predate a deletion. Reverting to an older bot or file configuration is not
a supported rollback after retirement. Roll back console code independently,
while retaining the bot's deletion-aware readers, runners and maintenance tools.
Do not remove retirement markers or cleanup receipts as part of routine pruning.

Validate using isolated fixtures and fake gateway/R2 services. Deployment does
not delete any campaign, send test adverts, or change repository assets.

## Recurring schedule editing

`genaebot-schedule-editing.patch` adds the authenticated schedule writer, read
metadata, recovery worker, and installer/drift support. It is based on bot commit
`44cc6a37d33ae7b2fdaa876b6abe15b18cd606be` **with
`genaebot-campaign-deletion.patch` applied first** (that commit already contains
campaign creation, scoped Firestore reads and campaign conversion). The schedule patch does not
include or reapply its dependency.

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-schedule-editing.patch
git apply /path/to/genaiebot_console/integrations/genaebot-schedule-editing.patch
python3 -m pytest -q workspace/lib/test_console_schedule.py workspace/lib/test_console_campaigns.py workspace/lib/test_campaign_deletion.py deploy/test_console_schedule_api.py deploy/test_console_read.py deploy/test_console_write_api.py deploy/test_console_campaign_api.py deploy/test_promo_cron_reinstall.py deploy/test_retire_borehole_promos.py deploy/test_scoped_console_api.py
```

Deploy the **bot first**, using its existing bearer token, Firestore write key,
and `GENAIE_CONFIG_SOURCE=firestore`, then deploy the console with
`CONSOLE_WRITES=1`. No new credentials or environment flags are needed. The bot
advertises `writes.scheduleEditing.edit`; old bots keep saving disabled with a
companion-update explanation. File/shadow mode and missing write keys also keep
saving disabled. Deploying these changes alone does not change any start time.

The new route accepts only start-time changes, with the displayed campaign day
and expected revisions:

```text
POST /internal/console/schedule
{"date":"2026-11-10","timezone":"Africa/Harare","changes":[{"slug":"borehole-drilling","time":"07:10","expectedRevision":"<64-character revision from the read model>"}],"actor":"operator name"}
```

Local development sends the same JSON on stdin to `workspace/bin/console-schedule --apply`,
which also attempts gateway reconciliation immediately. Run the bot console API
worker for automatic retry of local pending updates; repeating the same request
is also safe. Both return `campaigns: [{slug, minutes, scheduleEdit}]`. Campaign read records
add normalized `scheduleMinutes` and `scheduleEdit: {revision, editable, reason?,
status, confirmedMinutes}`. `status` is `pending` or `ready`; `confirmedMinutes`
is the last verified time on that displayed day (or null when it had no run).

An acceptance transaction saves every edited campaign and its audit record
together. Manifest campaigns receive a durable `scheduleOverride`; console-created
campaigns retain their existing schedule structure with an updated time. Existing
weekdays, timezone, commands, enabled states, timeouts, and alerts are retained.
Unsupported cron expressions remain uneditable; posting on the hour is refused
to retain the bot's existing scheduling rule. Times shown in Harare are
converted using the displayed date; edits that would leave the campaign's
existing weekdays are refused. A revision conflict rejects the whole draft;
repeating an already-saved time is a no-op.

Acceptance returns promptly with pending status. The existing worker wakes after
a write, verifies the gateway job by reading it back, and marks the schedule ready.
Pending edits retry each minute, including after restart. The regular idle polling
interval and existing gateway failure backoff remain unchanged. A timeout may mean
the configuration was saved; the console checks live configuration before allowing
an ordinary retry to be mistaken for a fresh edit. Failed or uncertain writes keep
the draft. The timeline shows saved desired times separately from last-confirmed
times while application is pending.

Cron installers and the drift checker consult live saved overrides rather than
restoring shipped defaults. Installers recheck the latest override under the shared
scheduler lock after registration. Borehole legacy-job retirement also verifies
against its saved time. Converted campaigns keep their existing job name; script
installers refuse to take over their reconciler-owned jobs. Conversion and revert
retain the latest saved time. Live config reseeding refuses to overwrite console schedule
edits. Schedule editing never invokes `cron run` and does not interrupt an active
broadcast or trigger a catch-up send when moved into the past.

## Indexed live views and request budgets

`genaebot-live-views.patch` targets bot commit
`2f30524ec5c64bd2804151ac7c89019d2071b076` (the production source checked during
implementation). It includes the earlier display-cache projection optimization,
plus the durable index, leased Listen stream, telemetry selection, live API routes,
runtime dependency installation, CI coverage and documentation.

```sh
git apply --check /path/to/genaiebot_console/integrations/genaebot-live-views.patch
git apply /path/to/genaiebot_console/integrations/genaebot-live-views.patch
python3 -m venv .venv-console
.venv-console/bin/pip install -r deploy/railway/requirements-console.txt
PATH="$PWD/.venv-console/bin:$PATH" ./deploy/ci-check.sh
```

Deploy the bot through its existing validated release pipeline first. Verify
`/internal/console/live/status` and ten-row group/campaign pages with the existing
console bearer token, then deploy the console. Indexed views always call the workspace's own bot API, even in local console
development, and deliberately refuse legacy full-directory fallbacks. Legacy endpoints remain available to older
consoles. Roll back the frontend before rolling back the bot.

Live routes use the same authentication and uncacheable responses as other console
routes. The private SQLite database stores encoded documents, a published
configuration generation, consistent resume positions and revisions. It watches
settings, lines, campaigns, groups and deletion receipts. It is not a writer or a
campaign targeting source. Fresh writer checks continue reading Firestore.

List/search/picker requests return at most ten rows. Cursors bind the query and
result revision; an invalidated cursor requests a visible-anchor reset. DMC and
members query local telemetry only for visible IDs. Discoveries query local
inventory against indexed membership. The schedule endpoint omits group payloads,
caption text and assets. Unchanged polls return only freshness metadata. After
writes, the API fences indexed config until a consistent stream boundary is newer
than the write. The API resumes the shared stream from its saved tokens after
a write to obtain that boundary promptly, rather than waiting for an idle
heartbeat. The bounded confirmation wait does not hold the projection lock,
so local telemetry remains available. If confirmation is delayed, existing
revision-aware views receive stale/unchanged metadata and retain their data.
Draft-addition lookups use the live GET proxy and retain drafts on read failure;
uncertain writes are never replayed.

A visible view renews a 90-second sync lease; browser resources poll every 30
seconds and pause when hidden/offline. One stream is shared across tabs. The
initial bootstrap, invalid resume/reset, changed credentials or changed index
schema may read all indexed documents; ordinary browser requests do not. Stale
results retain their age and drafts. The status endpoint reports sync lag,
streamed document count, rebuild count, active streams, indexed requests and
returned rows. Compare these and Firestore's read metrics during idle viewing,
scrolling, searching and assignments after rollout; local request-budget tests
are not a measured production reduction.

Verified locally against an isolated HTTP bot/index fixture: Schedule at home,
server search, ten campaign rows, lazy campaign sections, and no browser runtime
errors. Fake-stream protocol tests cover consistent bootstrap, persisted resume,
matching existence filters, incremental delete/update, atomic reset, retirement,
lease expiry and multiple consumers. Telemetry tests preserve rolling-window
coverage and member observation timestamps.


## Campaign table picture previews

The live-view patch now includes asset metadata in the shared Listen index
(schema 3). Deploy the updated companion bot **before** this console update.
Existing schema-2 indexes rebuild once; regular list searches, pagination and
polls read the local index without per-campaign detail or asset catalogue queries.
The existing Firestore read identity must be able to read the `assets` collection.
No R2 credentials or image bytes are added to the display index.

Campaign summaries gain `imageCount: number` and `thumbnailUrl: string | null`.
The count comes from declared pictures; the URL comes from matching the first
declared filename to an enabled, validated asset using the existing public URL
builder and `GENAIE_AD_ASSETS_BASE_URL`. Missing or invalid origins and missing
assets retain the count and show the fallback icon. Asset changes participate in
campaign revisions, while schedule responses retain their existing compact shape.
Full captions and asset lists remain behind the explicit detail request.

The console preserves the compact thumbnail, additional-picture badge and lazy
loading. An older bot without preview fields displays “Images unavailable” rather
than an incorrect zero. Deploying console code alone cannot restore previews from
an older bot that omits their metadata.

For an existing bot with the previous live-view patch already applied, apply
only `genaebot-campaign-previews.patch`. It is regenerated against genaebot
`60acf63` and touches the display index, the live API and their tests alone: the
`include_assets` plumbing it used to carry through `console-read` and
`console_campaigns.records` has since landed on main in its own right.

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-campaign-previews.patch
git apply /path/to/genaiebot_console/integrations/genaebot-campaign-previews.patch
```

For a clean installation, use the revised `genaebot-live-views.patch` in the
existing live-view sequence instead; it already includes this fix. Do not apply
both patches.
Verify with `python3 workspace/lib/test_console_live.py`,
`python3 workspace/lib/test_console_campaigns.py`, and
`python3 deploy/test_console_read.py`, with the pinned console stream dependencies
installed. Confirm `/internal/console/live/campaigns` returns preview summaries,
check the table after loading another page, and check that unchanged polls retain
pictures. Deployment does not send any adverts.

## Customer Bot instructions and live lookups

Deploy the paired live-lookup `genaebot` support before this console. The
historical `genaebot-customer-bot.patch` implements the retired knowledge-editor
contract and must not be applied for this feature.

`GET /internal/console/customer-bot` returns `instructions`, `revision`,
`publishedAt`, `publishedBy` and a read-only `sources` array containing source
`id`, `label` and `description`. It uses the full console bearer token; the
release-gate token has no access. This source list describes integrations, not
current network health. Actual factual lookups require live Firestore reads.

`POST` accepts only `instructions`, `expectedRevision` and `actor`. A stale
revision returns 409 and the current version. The bot rejects old `knowledge`
requests with a 400 upgrade message. The console rejects older bot responses
and explains that the bot must be upgraded. The existing `CONSOLE_WRITES=1`
switch enables publishing; read and publish target the same live gateway.

The bot preserves instructions from v1 publications and ignores their knowledge.
A replacement writes v2 and archives the previous publication privately in
`runtime/customer-bot/history/<revision>.json`. The workspace overlay cannot
replace those publications. Roll back the console before the bot, and restore
an archived v1 file only when deliberately returning to the old briefing model.
Neither deployment publishes a draft or sends customer messages. Campaign
ownership links and private advert status are deferred.

## Picture names the bot can cache

Deploy the paired `genaebot` fix before relying on any campaign whose pictures
carry long filenames; for a checkout based on genaebot `5c80a9c` the change is
in [genaebot-asset-filename-length.patch](genaebot-asset-filename-length.patch),
which also applies cleanly to the deployed `d251e71`.

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-asset-filename-length.patch
git apply /path/to/genaiebot_console/integrations/genaebot-asset-filename-length.patch
python3 workspace/lib/test_ad_assets.py
```

The bot caches a picture at `<cache>/<campaign>/<sha256>-<filename>` and writes
it through a `.<pid>.<hex>.tmp` sibling. A filename long enough to push that
component past the filesystem's 255-byte limit made `ad_assets.ensure` raise
`AssetUnusable: [Errno 36] File name too long`, which aborts the whole run
before it posts anything -- the campaign lost, not the picture. `Borehole
Drilling 2` sent nothing from 2026-11-14 16:25 onward for this reason, on both
its schedule entries, while the console reported every run as scheduled and
confirmed. The patch trims the readable tail to fit, keeping the digest whole
and the extension on the end.

The console side of the same bug is `CAMPAIGN_IMAGE_NAME_MAX` in
[src/domains/campaign-create.ts](../src/domains/campaign-create.ts): uploads are
named through `campaignImageFilename`, and `uploadError` refuses a longer name,
so a new picture cannot reach the bot with a name it cannot cache. The two caps
are independent on purpose -- the console's keeps new uploads sane, the bot's
keeps every already-stored name sendable. Deploy order does not matter and no
campaign document changes, so a campaign already holding a long filename starts
sending again on the bot deploy alone, with no edit in the console.

Deploying the bot restarts the gateway, so pick a window with no send run in
flight rather than one that merely avoids a cron minute.

## Tracked links in caption creation, editing, and previews

Deploy the paired bot update before deploying this console feature. For a bot
checkout at `687ee37`, apply
[genaebot-tracked-caption-links.patch](genaebot-tracked-caption-links.patch):

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-tracked-caption-links.patch
git apply /path/to/genaiebot_console/integrations/genaebot-tracked-caption-links.patch
python3 deploy/test_tracked_caption_links.py
python3 deploy/test_promo_captions_tracking.py
python3 deploy/test_console_read.py
python3 workspace/lib/test_operator_writer.py
python3 workspace/lib/test_console_live.py
```

The last test requires `deploy/railway/requirements-console.txt`. This patch adds
`tracking` to the validated campaign writer and returns current tracking settings
from the lightweight caption reads. Caption and tracking changes use one audited
campaign update; the console checks both original values before submitting it.
An older bot leaves tracked-link editing disabled while ordinary caption editing
remains available.

The assistant offers **Add tracked WhatsApp link** and recognizes the same request
in chat. It collects a fixed international number, including any configured bot
number, and asks which existing WhatsApp link to replace or whether to append.
The proposal uses `{ref_link}` and the campaign's existing tracking settings;
new tracking defaults to the campaign slug as its prefix and campaign name as its
label. The destination applies to all variants. Applying, undoing, restoring a
draft, and saving keep the caption and its tracking settings together.

Campaign cards show the per-group posting preview by default, with the editable
source under **Caption template**. The bot preview now shares the posting path's
redirect wrapper, so it shows the same registered `/go/…` URL instead of a direct
`wa.me` destination. Registering a preview reuses the existing durable link and
never increments its click count. Only following the public redirect does that.
The editor's writing preview remains explicitly labeled as a template because
group references and links are resolved for each target when posted.

`GENAIE_CAMPAIGN_CLICK_BASE_URL` must be configured on the bot for redirects and
click counts, as with the existing posting implementation. Unconfigured or
unavailable tracking retains the engine's existing direct-link fallback in both
posting and previews. Existing sent links and their click history are preserved;
this update does not rewrite stored campaign copy or send any adverts.


## Adding campaigns from the timeline

`genaebot-timeline-scheduling.patch` is based on genaebot
`7da1ba0a546c49ee02e247b2abaa11559773c58c`, which already supports creating
campaigns with no schedule (`campaignCreation.scheduleOptional=true`) and adding
their first independent run. Apply this patch to that base, or check it against
a newer revision before reconciling overlapping changes.

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-timeline-scheduling.patch
git apply /path/to/genaiebot_console/integrations/genaebot-timeline-scheduling.patch
python3 -m pytest -q workspace/lib/test_console_schedule_entries.py workspace/lib/test_console_campaigns.py workspace/lib/test_console_schedule.py workspace/lib/test_console_live.py deploy/test_console_read.py deploy/test_console_schedule_api.py deploy/test_console_campaign_api.py
```

Install the pinned `deploy/railway/requirements-console.txt` dependencies in the
test environment for the Firestore stream protocol tests. Deploy the **bot first**,
then the console. No new credentials, environment flags, or data migration are
needed. Existing schedules and enabled switches are retained.

The existing authenticated `POST /internal/console/schedule` entry contract gains
optional `weekdays` on `create: true` changes: unique integers, Monday=0 through
Sunday=6, with at least one selected. Omission keeps the existing daily-repeat
behavior. New entries use the request's bot timezone. Changing an existing run
continues to retain its recurrence; passing weekdays on an update is refused.
The bot advertises `scheduleEditing.weekdays=true`. The plus button stays disabled
on earlier bots; existing time edits and daily copy/paste continue to work.

Write responses include every changed entry, even when its recurrence excludes
the requested date. `occursOnDate=false` marks those entries; `minutes`/`time`
retain the chosen clock time and `confirmed` is null when there is no confirmed
occurrence on that date. Daily schedule reads continue to return only actual
occurrences. Revision checks, atomic audit/receipt writes, scheduler reconciliation
and idempotent replay are unchanged.

The console's creation action now rejects schedule and group-weekday fields and
requires `campaignCreation.scheduleOptional`. Restored browser drafts drop those
obsolete fields and receive a new creation request ID. Campaigns are scheduled
from Home with the plus button, then Save changes. Off campaigns stay off;
copy/paste remains available for daily repeat runs. An off-day addition is shown
outside the day bars while staged and after acceptance, until the next schedule
snapshot or page reload; it remains saved on its chosen weekdays.

Validate the console with `npm test`, `npm run typecheck`, and `npm run build`.
Verify a newly created campaign has no scheduler job, then add its first run,
save, reload, and check its weekdays and unchanged enabled switch. Scheduling
never triggers an immediate send.


## Discovery-based group roster

`genaebot-discovery-roster.patch` targets bot commit
`3f68ff4` (current `main` at implementation). It includes the bot code and
its regression fixtures. In a clean bot checkout at that revision:

```sh
git apply --check /path/to/genaiebot_console/integrations/genaebot-discovery-roster.patch
git apply /path/to/genaiebot_console/integrations/genaebot-discovery-roster.patch
./deploy/ci-check.sh
```

Requires the companion bot's `groupRoster: 1` live API contract and
`writes.groupRoster: 1`. Install `group_roster.py` together with the discovery,
account-control, config resolver, writer, campaign creation, live API, read bridge,
and broadcaster changes. Deploy the bot before the console. Older backends show
an explicit upgrade requirement; there is no Firestore-roster fallback.

`groups/<jid>` remains settings storage. There is no bulk rewrite or deletion.
Connection events, discovery scans, heartbeats and roster polling make zero
Firestore writes. The first explicit assignment/configuration save creates a
sparse audited settings document, atomically with its changes. Resetting settings
keeps the discovered row. Legacy discovery-dismissal controls are retired.

Runtime inventories include the connection identity hash, generation, heartbeat,
and successful scan generation. Successful complete scans replace membership;
failed scans retain observations without renewing scan freshness. Membership events
trigger debounced scans; self-removal prunes immediately. Heartbeats run every
30 seconds and expire after 90 seconds. Connected inventories expire after two
hours without a successful scan. Explicit pause retains the same linked identity's
inventory for configuration only; restart requires discovery for the new session.

Verify `/internal/console/live/groups` lists never-saved groups, removes disconnected
memberships, renews `roster.validUntil` on unchanged polls, and invalidates cursors
when roster content changes. Verify first assignment, reset, reconnection,
shared-line failover and a mid-run disconnect in a non-production workspace before
rolling out the console. Roll back the console before the bot. Discovery presence
is never restored from configuration snapshots or historical dismissal cutoffs.

## Permanent WhatsApp line deletion

`genaebot-line-deletion.patch` adds the bot half of **Delete line**. It is based
on genaebot `be0c35e` (including live discovery routing, timeline scheduling,
line creation, live views and reply policies).
Apply it to that revision or a descendant containing those changes, resolving
any subsequent source changes before deployment:

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-line-deletion.patch
git apply /path/to/genaiebot_console/integrations/genaebot-line-deletion.patch
python3 -m pip install -r deploy/railway/requirements-console.txt
python3 workspace/lib/test_line_deletion.py
node --test workspace/lib/console_accounts.test.mjs
python3 deploy/test_console_accounts.py
python3 deploy/test_console_api.py
python3 deploy/test_console_write_api.py
python3 workspace/lib/test_operator_writer.py
python3 workspace/lib/test_operator_config.py
python3 workspace/lib/test_console_campaigns.py
python3 deploy/test_promo_account_connectivity.py
python3 workspace/lib/test_console_live.py
```

Deploy the companion bot **before** enabling the console control. Set
`GENAIE_LINE_DELETION=1` on the bot service, so both the console API and campaign
runners inherit it. Retain its existing read key and console-only
`GCP_SERVICE_ACCOUNT_WRITE_B64`, with permission to write the workspace's
`lines`, `line_deletions`, `groups`, `settings` and `audit` documents. The
runtime/gateway still receives no write key. No R2 credentials are needed for
line deletion. The console continues to require `CONSOLE_WRITES=1` and the
member's Lines write permission. Older bots show the Delete control disabled
with an explanation.

The console's `POST /api/accounts/<id>/delete` accepts only `{}`. It derives the
audit actor from the signed-in operator and calls the bearer-authenticated bot
`POST /internal/console/accounts/<id>/delete` with `{ "actor": "..." }`.
Confirmed completion returns `{ "id": "...", "deleted": true,
"removedGroups": 0, "contactCleared": false }`. Refusals and uncertain outcomes
are non-2xx errors, and the console keeps the confirmation open for a manual
retry. Requests never start a retry loop in the browser.

Deletion records an audited barrier before stopping/logging out the account.
It then deletes each assigned group's configuration and campaign assignments
with a complete audit before-image, clears the shared contact setting when
needed, and removes only that account from authored gateway configuration.
WhatsApp groups, campaign definitions, send history and click history stay.
There is no transfer to another line. Saved preferences and the current discovery route both identify affected
groups. An implicit saved `account` counts as `default`, so deleting the default
line removes those assignments too. Pending group barriers prevent failover to
another discovered line from retaining their old campaign assignments; a group
rediscovered through another line after completion has no saved assignments.

A minimal `lines/<id>` tombstone and `line_deletions/<id>` receipt remain for
concurrency protection and recovery; the active line configuration and saved
login are removed. Live readers filter the retired line and its groups before
validation. Transactional writers refuse new references to the tombstone, and
campaign submission checks the live line/group rather than trusting a run's
older roster. One pending-deletion query is added to each live account read;
this reads only pending receipts. Pairing and shared login directories are
refused before a destructive change is accepted.

Large group cleanups stop at a bounded checkpoint and return a pending error.
Retry **Delete line** to resume after a timeout, restart, configuration conflict
or unavailable gateway. A pending line remains visible with other controls
blocked, even if the gateway account has already disappeared. Completion is
reported only after gateway removal is applied and the durable receipt is
saved. The console also retries its own pairing-record cleanup when needed.
An explicit **Add line** can reuse a fully deleted ID, including `default`;
ordinary linking, starting or stale configuration writes cannot recreate it.

After rollout, verify an unused test line disappears across refresh and bot
restart, the final line returns to the empty screen, and deleting an assigned
contact line removes its group records and makes future adverts use each
sending line's number. Keep the deletion flag enabled while retired markers
exist so campaign submission retains its fresh deletion checks.

## Campaign group previews across channels

`genaebot-campaign-channel-preview.patch` is based on genaebot
`67e48f5` and includes the bot fix and regression tests. Apply it to that
revision or a descendant after checking for overlapping changes:

```bash
git apply --check /path/to/genaiebot_console/integrations/genaebot-campaign-channel-preview.patch
git apply /path/to/genaiebot_console/integrations/genaebot-campaign-channel-preview.patch
python3 deploy/test_console_read.py
python3 workspace/lib/test_console_live.py
python3 workspace/lib/test_facebook_groups.py
python3 workspace/lib/test_telegram_groups.py
```

The live index tests require the pinned dependencies in
`deploy/railway/requirements-console.txt`. Deploy the bot **before** the console.
No new flags, credentials, database migration or assignment edits are required.
Existing Facebook and Telegram channel flags and discovery requirements apply.

The campaign preview now requests every supported channel, including paused
assignments and weekly cadence. WhatsApp retains its existing cap and rotation
rules; Facebook and Telegram use their discovered account availability, campaign
schedule and assignment pause. Their preview copy uses the same reply-number
helper as their senders, and Facebook copy receives its existing markup cleanup.
The preview endpoint and row shape stay the same. `targetCount` continues to mean
WhatsApp targets; the campaign detail summary adds `facebookCount` and
`telegramCount` for its displayed total.

Verify a mixed campaign and a Facebook-only or Telegram-only campaign in
**Where it goes**. Check channel badges, account, reference, variant and cadence;
load subsequent pages, refresh, and stage pause/resume/removal with the correct
channel IDs. A side-channel row that cannot post reads **Not posting today**,
not **At cap**. Failed refreshes retain the displayed rows and browser draft.
This patch changes preview reads only and does not trigger any campaign sends.

## Channel account status during Firestore outages

Apply `genaebot-channel-status-index.patch` to the companion bot after its scoped
Facebook/Telegram config reads and existing live-view support. The `lines`
operations on `/internal/console/facebook` and `/internal/console/telegram` now
read the workspace's shared display index and local sign-in files. They retain
the existing response fields and include `sync` freshness metadata. A cold
index returns unavailable status instead of confirming an empty account list.
Account configuration writes fence the index until their commit is observed.

```sh
git apply /path/to/genaiebot_console/integrations/genaebot-channel-status-index.patch
python3 workspace/lib/test_console_live.py
python3 deploy/test_console_api.py
python3 deploy/test_console_facebook.py
python3 deploy/test_console_telegram.py
```

Deploy the bot before this console. The console remains compatible with older
bots that omit `sync`, but those bots still need Firestore for these reads.
The console keeps loaded cards during errors, offers an inline retry, and retries
unavailable status once a minute while visible and online. Home keeps its
five-minute account polling interval and marks stale indexed results as last
available. Campaign sends and mutations still require fresh validation.
