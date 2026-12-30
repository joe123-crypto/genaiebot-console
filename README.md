# Genaie

An operator UI for the Genaie WhatsApp bot (`../genaebot`). It covers the parts
OpenClaw does not provide or exposes too technically: which groups the bot is
in and what should advertise where, what each campaign will actually send, and
how the day's slots fit together.

It is **not** a reimplementation of OpenClaw's own control UI.

## How it reads state

The console keeps no copy of bot state. Campaign group drafts are stored only
in the browser. **Every user has a workspace and sees only its data**: their own,
or one they joined by invite link. Up to five people can share a workspace, with a
read or write level per area; see [Members](docs/authentication.md#members-sharing-a-workspace).
Each workspace has its own bot deployment. The console's one registry,
`consoleUsers/{uid}` and `workspaces/{id}`, says which bot that is. See
[Workspaces](docs/authentication.md#workspaces-whose-data-a-request-sees) and
[Provisioning a workspace's bot](docs/provision-bot.md).

A new sign-up's workspace has no bot. Its pages show `/setup`, and the console
makes no bot call for it. Where `BOT_PROVISIONING` names a provisioner, that
screen creates the bot itself -- `railway` builds a real one, with its own
service, volume, domain and config; `stub` walks the same screen without
building anything. Everywhere else it hands over the workspace ID for the
manual runbook.

Live data on every screen comes from the user's own bot, through one of two
adapters in [`src/lib/bot-client.ts`](src/lib/bot-client.ts):

- **remote** (always in production): calls the console API of the workspace's
  bot on Railway, which runs that same script in its container. The address
  comes from the workspace record, and the token is derived per workspace from
  `BOT_TOKEN_SECRET`. No environment variable names a bot, so there is nothing
  to fall back to.
- **local** (development only, `BOT_SOURCE=local`): runs
  `workspace/bin/console-read` out of a genaebot checkout, with
  `GENAIE_WORKSPACE_ID` set to the signed-in user's workspace.

Both adapters therefore execute **the same script**, which lives in genaebot
rather than here. That is deliberate: the bridge imports the bot's own
`promo_membership`, `promo_caps` and `promo_broadcast` modules rather than
reimplementing them, so a caption preview uses the same text, ref code and
daily cap decision as the cron. It shows the direct `wa.me` destination.
Tracked links are issued when the bot sends the campaign.
It never changes operator config, contacts the gateway, or records a cap snapshot.
The bot maintains private config display caches and outage snapshots on its volume.

Schedule, Groups, Campaigns and assignment pickers use the bot's durable SQLite
display index. One shared Firestore change stream serves visible tabs and the
bot scheduler. The scheduler keeps it active; otherwise it stops after 90 seconds
without a visible-page request, retaining durable resume positions.
The initial bootstrap or a required reset reads the indexed collections once.
Normal lists, searches, scrolling and polling query the index rather than Firestore.
External changes arrive through the stream. Stale indexed data stays visible with
its age; every save still requires successful live Firestore validation.
Deploy the companion live-view bot support before this console version; no
full-directory fallback is attempted when its endpoints are missing.

Visible pages coalesce read views into a bounded read-only batch. Each batch
resolves the authenticated user and fresh workspace membership once; its views
share that verified target, with per-workspace request deduplication and private
pairing-session filtering. Writes retain their independent fresh access checks.
Hidden tabs suspend polling. Existing read endpoints remain compatible.
Channels account status and membership reads join these batches. Idle account
status follows the aligned 30-second page heartbeat; active QR sessions retain
fast checks. Account actions and private pairing-session reads use their dedicated
routes, and each request still verifies current workspace access.

Facebook and Telegram account cards distinguish an unavailable status read from
a confirmed empty account list. Failed reads retain loaded accounts, mark their
status unavailable, and retry once a minute while the page is visible and online.
The Channels Refresh button checks all three platforms. Home retains its
five-minute Facebook and Telegram polling interval and labels stale index data.
The companion [channel account display patch](integrations/genaebot-channel-status-index.patch)
serves account lists from the bot's shared local display index without additional
Firestore directory reads. Apply it to the bot before rolling out this console
to preserve account visibility during a quota outage.

The navigation shell displays bot quota estimates at 60%, 80% and 90%, links to
Google's actual usage dashboard, and labels partial-day coverage and exclusions.
It also shows per-channel failed/partial run results, held Facebook destinations,
uncertain Telegram deliveries and WhatsApp authentication/decryption incidents.
These diagnostics never trigger a broadcast or replay an uncertain delivery.

Firestore quota refusals keep the group editor and its draft open, explain that
nothing was saved, and allow a manual retry. Backend display reads wait five
minutes between failed refreshes and retain the original snapshot timestamp and
failure reason. Unknown write outcomes, including timeouts, still say the change
may have happened. This does not increase Firestore quotas or change billing.

The same build runs locally and on Vercel:

| `BOT_SOURCE` | Adapter | Reads |
|---|---|---|
| unset (or production) | remote | `GET <workspace bot>/internal/console/*` with the workspace's derived token |
| `local` (development only) | local | `$GENAEBOT_CHECKOUT/workspace/bin/console-read` for the user's workspace |

## Running it

Workspaces receive a seven-day free trial once their bot is ready. Subscription
payments are arranged directly with the developer through `/subscription`, and
access is activated using the workspace administration CLI. Expiry locks console
operations and the background worker stops the bot without deleting its data.
See [manual subscriptions](docs/subscriptions.md) for existing-workspace migration,
payment grants, suspension, renewal and rollout verification.

```bash
npm install
npm run dev
```

| Variable | Meaning |
|---|---|
| `BOT_TOKEN_SECRET` | Server-only secret, 32+ characters. Each workspace's bot token is derived from it |
| `CONSOLE_WRITES` | `1` arms editing controls; anything else keeps every screen read-only |
| `BOT_SOURCE` | `local` (development only) runs the bridges from `GENAEBOT_CHECKOUT` |
| `GENAEBOT_CHECKOUT` | Path to a genaebot checkout for the local adapter; defaults to `/home/joseph/projects/genaebot` |

`BOT_API_BASE_URL`, `BOT_API_TOKEN` and `BOT_WRITE_*` are gone. A console-wide
bot address is exactly what would let one user's request reach another user's
bot.

`npm run dev` binds to `127.0.0.1`. Open `http://localhost:3000` and sign in
with Google. Every console page, API and server action requires a verified
Firebase session, including when writes are disabled. See [authentication setup](docs/authentication.md).

```bash
npm run typecheck
npm test
npm run build
```

To preview Today's random-delivery dashboard with sample data and no bot or
sign-in, run `npm run preview:random-delivery` and open `http://127.0.0.1:3000/`.
The Campaigns, Platforms and Accounts tabs are interactive. Add `?theme=dark`
for dark mode, `?long` for a long campaign list, or `?warnings` for a status
warning. Run `npm run test:random-delivery-layout` for its browser layout checks.

## What works today

Settings includes an opt-in **Random delivery** workspace switch. With the
[companion bot update](integrations/README.md#random-delivery-across-platforms),
individual ads mix across campaigns, platforms and accounts between 05:00 and
22:00 Africa/Harare. Existing recurrence counts, weekdays and caps remain;
saved clock times apply when fixed scheduling resumes. The mode applies
immediately, enforces a 30-minute destination gap, and defers leftovers at 22:00
without catch-up. The feature remains off by default.

With the [workload balancing update](integrations/README.md#workload-balancing),
Today shows workspace completion and account progress. Settings → Delivery →
**Balance account workloads** is optional and defaults to off. It changes which
eligible account goes next, keeping each group's sender and supported failover.
Three turns favor the lowest processed share and the fourth favors the account
waiting longest. Only confirmations count toward completion. Distribution
evenness compares confirmed counts within a platform. Different assignments
can lower the score even when every account finishes its work.

While random delivery is enabled or still effective, Today shows delivery
totals and tabbed campaign, platform and account breakdowns. The timeline and
its editing controls appear only in fixed mode; live sync and account warnings
remain available in both modes.

In random mode, **Add campaign** opens the runner picker. Choose a switched-on
campaign without an existing recurring run, its posting weekdays, and a required
**Time in normal mode**. **Add to runner** saves directly; random delivery ignores
the saved time until fixed mode resumes. Already-scheduled and switched-off
campaigns cannot be added again. A lost reply retains the original request for
**Retry original request**, even after closing the dialog or changing modes.

Campaign details include an opt-in **Spread delivery** trial under **Posting
pace**. It requires the companion bot's versioned `spreadDelivery` capability
and `deliveryMode` writer field; older bots keep the control disabled. Existing
campaigns default to `standard`. Saving a change updates the mode and its job
timeout together and waits for scheduler acknowledgement. It affects the next
occurrence that has not already been planned.

Spread delivery uses durable, shuffled occurrence plans, workload-based windows
of at least one hour, and shared pacing across campaigns using the same WhatsApp
line. It includes 20–60-second spacing and 3–8-minute breaks after 8–15 attempts.
The timeline shows the delivery window, estimated finish by line, and pending,
deferred and uncertain targets. At expiry, remaining targets are deferred;
the bot does not accelerate or automatically catch up outside the window.
See [the backend integration and trial measurement instructions](integrations/README.md#window-based-posting-trial).

| Screen | State |
|---|---|
| Overview | Live. Group/chat memberships and connected accounts across WhatsApp, Facebook and Telegram, with compact platform indicators and per-platform breakdowns in the information popovers. Shared destinations may count under more than one account. Failed reads retain labeled last-available values and make current totals partial. Random mode shows delivery totals and tabbed breakdowns; fixed mode shows today's planned ads, slots and per-line reach in the timeline. All-time and daily link clicks require the companion bot update that reports totals; without it the card says so rather than showing a count. |
| Groups | Live. One searchable, filterable table: DMC, members, caps, rotation, expandable notes. **Join group** requests membership through an active, connected line using an invite link; requires the [companion bot update](integrations/README.md#joining-whatsapp-groups). Groups appear through normal discovery after membership is granted. |
| Campaigns | Live. Searchable and filterable, with New campaign creation when the companion bot support is deployed. Each row can switch its campaign off and on. |
| Campaign preview | Live. Campaign Details shows estimated link clicks as a total and by group. Caption templates can be added, edited and deleted when writes are enabled; saved previews include per-group refs and links. Pictures are shown from the bot's asset index; adding and removing them is not wired up. |
| Customer Bot | Publish reply instructions and review the live data sources used for customer answers. Requires the companion bot API update. |
| Schedule | Live in fixed mode. Drag start times and save recurring schedule changes when the companion bot support is deployed; pending gateway updates and per-line overlaps are shown. |
| WhatsApp lines | Live account status, QR linking, unlinking, pause and start through the gateway API. Permanent deletion, with typed confirmation and automatic assignment cleanup, requires the [companion bot update](integrations/README.md#permanent-whatsapp-line-deletion). A workspace starts with no lines: the first one it adds is called `default` and is not asked about, later ones are named by the operator, and each is given its configuration document once WhatsApp reports its number. |
| Setup | Where a workspace with no bot lands. With `BOT_PROVISIONING=railway` it creates the bot for real -- its own Railway service, volume, domain and config -- and reports each stage, then sends the user to WhatsApp lines to link a number; `stub` walks the same screen without building anything. Otherwise it shows the workspace ID for [the manual runbook](docs/provision-bot.md). |

Overview's total and a campaign's own total are not the same measure and will not
add up: the bot filters Overview to group links so rollout smoke-test links stay
out of it, while a campaign's report counts every link it issued. Daily counting
starts when the bot process boots, so the first day is marked partial.

Writes are off by default. Set `CONSOLE_WRITES=1` in an environment where console
access is controlled. Edits go to the bot's config writer -- the same console API
as the reads, `POST /internal/console/config/<collection>/<id>`, behind the same
token -- which judges every change with the bot's own validator and commits it
with an audit record. A refusal comes back with the bot's reasons. Caption changes
use the bot's canonical Firestore campaign document, rather than keeping separate
copy in the console.

**Two switches have to agree before a control is armed.** The console's own
`CONSOLE_WRITES`, and the bot's report of what it will accept: `overview.writes`
says whether the bot holds a write key and lists, field by field, what its writer
takes (`src/lib/write-capabilities.ts`). A control the bot cannot honour is shown
disabled with the bot's reason -- no write key yet, a field it does not accept
yet, or a bot too old to report any of this -- rather than failing on save. When
the bot reports `affectsProduction: false` (its campaigns still read
membership.json), saving is allowed but every screen warns that it will not change
what is sent.

Campaign caption cards are read-only. The pencil beside each trash button opens
`/campaigns/[slug]/captions/[variant]/edit`; **+ Add variant** opens the same editor
with a blank caption. Edit the template manually with a live preview, then use
**Save caption** to save and return to the campaign. Template placeholders such
as `{bot_number}`, `{ref}` and `{ref_link}` remain editable; group-specific
substitutions appear in the campaign's saved previews.

The editor's bottom chat panel uses **OpenRouter** with
`deepseek/deepseek-v4.1-flash-1017`, matching the OpenClaw bot. Set
`OPENROUTER_API_KEY` on the console server (in `.env.local` for development).
The key stays server-side. AI is unavailable when it is missing; manual editing
and saving continue to work.

The assistant receives the current caption and up to ten recent chat messages.
It supports follow-up edits and returns a complete suggestion or a clarifying
question. **Apply suggestion** updates the draft and supports Undo; **Save caption**
is the separate action that commits it through the bot's caption writer. The
provider is instructed to preserve facts unless changes are requested, and the
server rejects suggestions that change template placeholders. Added calls to
action and links can be returned as append-only edits, which the server joins
to the unchanged original caption.
Rejected responses stay in the chat context so follow-up corrections retain the
original request. Manual edits make previous suggestions stale. Provider
failures keep the caption and conversation
visible and offer a manual retry; paid calls are never retried automatically.

Editor drafts survive navigation and reloads in the same tab using session
storage, separately for each campaign and variant. **Back to campaign** keeps the
draft; **Cancel** explicitly discards it. Automatic refresh preserves edits, and
saving refuses captions changed since the draft began. **Reset to latest** loads
current captions when a conflict occurs. If browser storage is unavailable,
drafting continues in memory with a notice.

The campaign's trash buttons still stage deletions: **Save changes** commits them
and **Reset** discards them. Save or reset these deletions before opening an
editor or adding a variant. At least one nonblank caption must remain.

Caption persistence also requires the companion bot update in
[`integrations/genaebot-caption-variants.patch`](integrations/genaebot-caption-variants.patch).
See [`integrations/README.md`](integrations/README.md) for its base revision,
installation and verification. Until a bot with it is deployed, the bot does not
list `captions` among its editable fields, so **Save changes** stays disabled with
that reason and the editor works as a draft.

## Editing the Customer Bot

Open **Customer Bot** to edit reply instructions for public WhatsApp
conversations and review its connected data sources. Maintain offers in
**Campaigns**; the bot looks up relevant current campaign information on every
factual turn. There is no separate business-knowledge editor. Borehole quotes
still use the existing provider catalogue, and runtime service restrictions
override campaign copy.

Draft instructions stay in the current browser tab. **Review changes** compares
versions, and **Publish to WhatsApp bot** updates the next eligible reply,
including in an existing chat. Publishing retains optimistic revision checks.

Deploy the companion live-lookup bot support first (see
[integration notes](integrations/README.md#customer-bot-instructions-and-live-lookups)).
The page always calls the workspace's own bot API, even with the local adapter.
`CONSOLE_WRITES=1` enables publishing. Legacy knowledge-bearing publishes are
rejected by the updated bot; old tab drafts use a separate v1 storage key and
cannot overwrite the new instructions-only draft.

## Searching and filtering a list

Both list screens wear the same bar: a search box, facet menus, a **Clear
filters** button and a count of what is on screen. The mechanics below are
described once under Groups and hold for Campaigns too; only the facets differ.

### Groups

Discovery supplies the roster. Firestore holds optional campaign assignments and
operator settings; a saved document never proves presence. New discoveries appear
in the main table without registration or writes. Disconnecting or unlinking a
line removes its memberships. Reconnection requires a new successful scan and
restores saved settings. Paused lines keep their last confirmed groups available
for configuration, with posting disabled. Shared groups appear once and use one
healthy member line, preferring the saved posting line.


Eighty-odd groups do not fit on a screen, and most of them have no name — the
jid is the only thing that tells two rows apart. So the Groups screen is one
table with a search box and four filters above it, rather than the three fixed
cards it used to be.

**Search** matches a group's name and its id. Both forms of the jid are
searched, so a jid pasted whole out of a log finds its row and so do the bare
digits printed under the name. A group with no name is searchable as
`unnamed group`, which is the label it actually shows; without that the one
thing on screen would be the one thing you could not look for.

**Status** carries the old partition and the four statuses in one control. The
views — needs a decision, advertising, active in no campaign — are the three
cards, and they ask the question through the same `needsDecision` the sidebar
badge counts, so the two cannot drift apart again. **Line**, **Campaign** and
**Tier** are built from the rows actually on screen. Campaign lists the
campaigns a group is configured for, switched-off ones included and marked
`(off)`: `promos` is intent and deliberately keeps them, so leaving them out
would make their groups unreachable from here. Every filter narrows the last.

Rows needing a decision still sort first, so the flat table reads top to bottom
in the order the three cards did.

**Daily Message Count (DMC)** counts incoming messages over the last 24 hours,
excluding bot posts and system events. **Members** shows the newest WhatsApp
member-total observation. Both appear in configured and Unassigned group rows.
Missing observations display `—`, while an observed zero displays `0`. DMC is
marked **Partial** during the first 24 hours of collection or monitoring gaps;
member counts older than two hours are marked **Stale**. These observations do
not change the activity tier, caps, or campaign targeting.

### Assigning campaigns, and the days they post on

The **+** beside a row's chips adds campaigns to that one group; ticking rows and
pressing **Add campaigns** adds them to up to a hundred groups at once. Both open
the same dialog, and in it every ticked campaign can be given its own posting
days: **Only on certain days** writes the group's `weekly` entry for that campaign
alongside `promos`, in one change the bot either takes whole or refuses. The chip
then reads `Fruit Trees · Tue/Thu`.

A campaign left untouched sends no days at all, so a restriction set elsewhere
survives a later add. Ticking all seven days is not a restriction but the absence
of one: it clears the entry, and the campaign is daily again. That is also how an
existing restriction is changed — tick the group, press **Add campaigns**, and
choose the campaign it already has. Days the campaign's own schedule never fires
on simply never post; nothing here moves its cron.

The control needs the bot to accept `weekly` as well as `promos`. Where it does
not, the dialog says so and adds campaigns without days.

**More** expands a configured row to show its complete operator note, full ID,
DMC window and coverage, and member observation time. It works in read-only
mode and stays expanded across automatic refreshes. Note editing remains in
the Edit dialog; edit and delete actions stay beside the row.

### Resetting group settings

Every discovered group is immediately listed and configurable. **Reset settings**
clears its campaigns and custom settings, keeping an audit record. The group stays
in the table while an eligible line discovers it. The dialog can also explicitly
leave through the displayed member line or clear local send history. Another
member line keeps a shared group in the roster.


### Campaigns

The Campaigns table carries the same bar, with the facets that mean something
for a campaign. **Search** matches the title, the id beneath it and the ref
prefix, so `BH`, `borehole` and `borehole-drilling-promo` all reach the same
row. **Status** is the useful one: running, switched off, failing to load, or
running but pointed at no groups. **Line** matches a campaign that posts
through that line among several, unlike a group, which has exactly one.
**Cadence** separates the campaigns with weekly-only groups, and **Slot**
buckets them by the part of the day their cron fires in — including the
campaigns whose time cannot be read, which the Schedule screen drops and this
one must not.

Nothing here reorders the table: the bridge sends campaigns in the order they
run through the day, filtering preserves it, and `daySlots` is no help because
it leaves out exactly the switched-off and unscheduled rows this screen exists
to show.

With writes enabled each row gains an **Actions** cell: the campaign's own
on/off switch, and a **Delete** that is deliberately shown switched off.

The switch is the same one the campaign's page carries, asking the same
question in the same words -- stopping a campaign should not require opening
it first. A campaign posts only when this switch is on *and* a cron is
registered for it, and the confirm dialog says so when there is no cron.

**Delete permanently removes a campaign**, after confirmation, when the bot
advertises `writes.campaignDeletion.delete=true`. Both manifest campaigns and
console-created campaigns are supported by the companion
[`genaebot-campaign-deletion.patch`](integrations/genaebot-campaign-deletion.patch).
Older or unconfigured bots keep the button disabled with the reason.

Deletion commits a durable retirement marker and audit record before background
cleanup. It removes the campaign from active views and cap allocation, bars
remaining sends in a run, and removes group assignments, owned cron jobs and
exclusive R2 picture objects and runtime caches. A message already being
submitted may finish. Shared objects, historical activity, audits, source files
and existing container images are kept. The campaign ID stays reserved.

The Campaigns screen shows durable pending/complete cleanup notices, including
after reload. A failed gateway or picture cleanup is retried by the bot, without
restoring the campaign. Timeouts say the result is unknown; repeating deletion
returns the same receipt. Turning a campaign off remains the reversible option.
See [deployment and compatibility instructions](integrations/README.md#campaign-deletion)
before enabling this capability.

With ten campaigns the search box earns less than it does on Groups. The
status views are the point, which is why the **Needs attention** card now links
to them: "Campaigns with no groups" opens the table already filtered to the
rows it counted. Each linked item and the view it opens share one predicate, so
the number in the card and the rows on screen cannot disagree. The three group
items in that card link the same way. Items with no view that isolates them —
the Firestore comparison, the config source — stay plain text.

## Automatically discovered groups

The Groups page includes an **Unassigned** section when the bot provides
`discoveredGroups` and `groupDiscovery`. It shows the full group name and JID,
every observed account and the last-seen time. These rows are metadata
observations, not advertising configuration; no campaigns or write controls are
attached automatically. Already configured groups remain in the existing tables.

The bot scans through its existing WhatsApp connections after connect and
hourly, saving observations on its persistent volume. The console only reads
that saved inventory. Waiting, stale, failed and disabled discovery are shown
beside retained observations, which are not proof of present membership. The
section is hidden for older bot versions that omit the extra fields. This works
with either the local or remote read adapter and needs no console write access.

With console writes enabled and a companion bot that supports discovery removal,
choose **Remove** on an Unassigned row and confirm. This dismisses the saved
observations across all lines and browsers. A later scan that sees the group
can bring it back. The **Add to bot** action still puts a discovered group on
record for campaign assignment.

## Campaign group drafts

The campaign’s **Where it goes** table supports browser-saved drafts. **Add groups**
selects existing active groups from the Groups list; **Remove** asks for confirmation
before removing an assignment from this campaign’s draft. **Pause** keeps the
assignment but marks it paused for this campaign only, and **Resume** restores
participation under the normal cap and cadence rules. These controls are available
even when backend writes are disabled.

Changes save automatically in this browser, separately for each campaign, and
survive navigation, reloads and automatic refreshes. **Reset draft** discards local
changes and restores current live targets. Open tabs synchronize saved drafts and
resets for the same campaign. Draft additions that are no longer known
or active are removed with a notice. If browser storage is unavailable, edits stay
in memory and the table reports that they cannot persist.

**Drafts do not change the bot or its configuration.** The statistics above the
table stay live, and added rows have no calculated posting preview. Applying group
assignments or pauses to real sends needs a future backend integration.

## Campaign pictures

Every advert is a caption **and** a picture, so a campaign page lists its whole
picture set in the order the bot declares it, and each row on the campaigns list
carries a thumbnail. Where a campaign declares several, the bot posts one of them
per day chosen by the date, so a group never sees the same one twice running; the
console names that order and deliberately does not say which picture goes out
today, because picking it is `promo_broadcast`'s job and not something to
reimplement here.

**The pictures themselves come from the bot's asset index.** The images live in a
Cloudflare R2 bucket and the index of them in Firestore, so the bot reports each
picture's public URL beside the basename its `post_ad.py` declares, and a tile
loads that URL directly. Picture previews use public URLs and never proxy the bytes. Campaign creation
uses a server-side bucket-scoped upload token to sign direct browser uploads: the URL is composed on the bot from one
environment variable, so putting a custom domain in front of the bucket moves the
console with it and changes nothing here. The keys are content-addressed, so a URL
never changes meaning and the browser can cache it indefinitely. Each
workspace's pictures sit under `workspaces/<id>/campaigns/<slug>/` in the bucket,
the same tree its documents have in Firestore; deleting the account deletes that
prefix. (Older bots used `ads/` and `w/<id>/ads/`; that `ads` was a folder name,
not the WhatsApp line called `ads`.)

Two lists meet on that screen and are reported separately rather than merged,
because they are two different claims and the day they disagree is worth seeing:
what the campaign's post script declares, which is the tile list, and what the
index says, which is where the pixels come from. A tile whose name the index does
not mention keeps its unavailable state, and the card says how many — that is a
picture the campaign declares and the bucket has never had.

The screen stays honest about two further things rather than implying otherwise:

- **Before the R2 cutover the tile is not what goes out.** While the bot's picture
  source is `repo` it attaches the copy baked into its container, and the card says
  so and names the directory that copy is in. The two are the same bytes while the
  index matches the checkout.
- **Add and remove are shown but switched off.** A campaign's pictures come from
  the `IMAGE` / `IMAGE_PATH` constants in its own `post_ad.py`, not from the
  record the console can write, and the write bridge has no field for them. The
  controls carry that reason in prose and as hover text.

An index the bot could not read costs the pictures and nothing else: the tiles fall
back to naming their file and the card repeats the bot's own account of what went
wrong, rather than implying the campaigns have no pictures. Picture *writes* still
wait on a companion bot update, in the same way caption writes waited on their
patch.

The home page is the editable live Schedule; `/schedule` redirects there. The old
overview cards have been removed. Its clock advances locally every 15 seconds and
its small schedule response polls every 30 seconds. Draft drags survive updates.

Groups and Campaigns initially fetch ten rows, and scrolling or **Load more**
fetches another ten. Search is debounced by 300 ms; changing a filter queries the
whole index directly instead of narrowing only loaded rows. Results reflow
around the visible row when their revision changes. Open group editors retain
the original record and draft independently of the table's current rows.

Discoveries and visible DMC/member observations update in separate 30-second
requests. Those observations come from the bot's local inventory and telemetry.
Only visible group IDs are requested for metrics. Campaign sections and paginated
assignment pickers load when opened. Browser polling pauses when hidden/offline
and resumes with one request. The shell never refreshes the entire page.
Internal links disable prefetch, and gateway credentials stay on the server.

## Campaign read failures

Campaign details, previews, group membership and write capabilities load
independently. A failed read leaves the rest of the campaign page visible.
Previously loaded sections stay on screen, marked out of date with the time
they last loaded and a **Retry** button. When a section has never loaded, it
shows an unavailable placeholder. Unsaved captions and browser group drafts
survive failed refreshes; saves that need unavailable data stay disabled until
recovery. Failed membership reads never remove draft additions. Retained data
lives only in the mounted campaign view and is cleared when navigating to a
different campaign or reloading the browser.

The remote adapter limits reads to two simultaneous requests per console server
process, including sidebar overview reads, and shares identical requests only
while they are in flight. It retries HTTP 503 reads up to twice, respecting
`Retry-After` with a maximum five-second delay (or one and two seconds when the
header is absent or invalid). Each fetch has a fifteen-second timeout. This
reduces collisions with the gateway's two-process bridge limit; independent
console processes can still encounter a busy gateway. Writes are never retried
automatically. Bot routes and payloads remain unchanged.

## Firestore read budgets

The bot update in `integrations/genaebot-firestore-scoped-reads.patch` replaces
full configuration scans with operation-specific reads. Deploy that compatible
backend before this console; older bots retain the previous read and save paths.

- Campaign details and previews query groups whose `promos` array contains the
  selected campaign. Weekly and paused assignments remain included. Campaign
  sends use the same targeting query, with live reads and bounded snapshots.
- Editing or deleting an existing group reads that group and shared validation
  dependencies. Campaign creation reads only the selected groups. Switch and
  caption save checks read just the campaign document. Settings and caption checks read no group collection. The
  capabilities endpoint reads no Firestore documents. Sidebar badges use count
  aggregations instead of downloading groups, previews or pictures.
- The campaign's group directory loads when **Add groups** opens. Saved browser
  draft additions are checked by ID; a failed check retains the draft.
- Indexed console displays use one leased change stream and 30-second resource
  polling. Legacy read bridges retain their bounded config cache. Strict save
  checks bypass both the display index and legacy display caches.
- Campaign group changes use one transactional batch (up to 100 existing groups),
  reading shared rules once and committing changed groups with their audits.
  Validation or conflict failures write nothing; uncertain commits are never
  replayed automatically. An older bot uses the existing per-group save path.
- Schedule reconciliation queries only console-created campaigns every five
  minutes, backs off after failures, and skips unchanged status writes. Campaign
  configuration saves wake reconciliation immediately.

Broad reads remain for the overview, complete group/campaign lists, creation
rank allocation and shared-setting validation that can affect other groups.
No data migration, billing setting change or additional database is required.
The backend keeps scope-specific snapshots separate from full snapshots, and
cache invalidation fences in-flight reads both in the bot and console process.

## WhatsApp account controls

These always use the workspace's own bot API, even when running the UI locally. Deploy the companion `genaebot` backend changes first;
the checkout-only `console-read` adapter cannot operate WhatsApp accounts. The
backend uses its pinned OpenClaw 2026.9.9 SDK and existing gateway credentials.
Browser requests go through same-origin Next.js routes; tokens remain server-side.
Account mutations also respect `CONSOLE_WRITES=1`; live status remains available
when writes are disabled. Permanent removal is deferred. Console access requires Google sign-in.

- **Link** adds a new account or pairs an existing unlinked one by QR. For a
  disconnected line with a saved or unknown login, confirm **Replace login and
  show QR** to clear that login and open pairing automatically. Configuration,
  assignments, contact references and reply policies stay in place. The console
  checks status again before replacing a login and retains it if the line has
  reconnected. Active pairing sessions resume without clearing the login. New
  accounts have replies disabled and no group assignments.
  If the gateway defers applying a line change while current work finishes, the
  dialog checks status and offers **Check status**. Once ready, choose
  **Continue relinking**; mutations are never retried automatically.
- **Unlink** stops sends/replies and clears the saved WhatsApp login after
  confirmation. Configuration, assignments, contact references and history stay.
- **Pause** stops sends/replies and retains login. It survives gateway restart.
- **Start** reactivates a paused account without a QR. An invalid login needs Link.

The backend may include optional recovery information. Line cards distinguish
reconnecting, cooldown, authentication required, competing sessions, rejected
connection versions and restrictions. **Retry connection** keeps credentials and
restarts only the affected enabled line. **Review restriction** requires an
explicit review of the phone's notice; it cannot remove WhatsApp enforcement.
A paused line remains paused after review until Start is chosen. Unknown or old
backends without recovery fields retain the existing account controls. Ordinary
connection errors direct the operator to recovery status before replacing a login.
No recovery action replays advertisements that were missed or submitted with an
unknown outcome. Deploy backend recovery support before this console update.

Existing reply policies are preserved. `REPLIES_DISABLED=1` blocks starting the
default account; after removing it, use Start explicitly. Messages already
submitted to WhatsApp may still arrive after stopping an account.

Idle status is checked every thirty seconds. During pairing, routine account and
membership polling pause and the console reads only the worker's pairing result,
every two seconds while visible and online. Temporary failures back off to four,
eight, then fifteen seconds; successful reads restore the two-second interval.
Both pairing screens keep the current QR in memory and send a private snapshot
validator on subsequent reads. Unchanged snapshots return HTTP 304 without an
image or JSON body; rotated QR codes and activation/terminal changes return the
full session. Every read, including 304, checks fresh creator ownership. Older
bots without validators retain the existing full-response behavior. No QR or
validator is written to browser storage.
Returning online or to the visible page checks immediately. No Link action is
replayed. The native QR lifetime stays three minutes. Once WhatsApp accepts the
pairing, activation gets a separate, fixed five-minute deadline. The QR disappears
while the bot finishes connecting; success requires a live connected line.
The creator's console reservation covers the maximum eight-minute attempt.
Retries allow a one-minute response grace period; a browser that missed acceptance
also allows for activation after its last QR snapshot. Access refusals and missing
sessions stop automatic reads immediately.

Deploy the companion `integrations/genaebot-whatsapp-slow-network.patch` before the
console. The bot's serialized worker continues when the browser is closed or
offline; Continue linking shows the same attempt's latest progress. Process
restarts retain the existing saved-login recovery behavior. Failed account reads replace connection
badges with unavailable status and disable actions until a successful refresh.
Configured membership counts load separately and remain distinct from delivery
or socket state. Overnight standby stays authoritative (wake 05:45 Africa/Algiers).

For the isolated worktree, install dependencies and run `npm run dev` from that
worktree. Do not start a second bot gateway against the same WhatsApp credentials.
The companion patch also adds sanitized initial-pairing diagnostics for QR,
registration, persistence, socket replacement and activation. The pinned adapter
already disables full-history sync. These changes reduce response traffic and
make failures diagnosable; an affected +263 account must still be tested after an
authorized rollout before calling its login problem resolved.
Tests cover simulated scans and the pinned gateway SDK; a real QR scan requires
the account owner's phone.

## Conventions

Next.js 15 App Router, React 19, TypeScript, vitest. Plain CSS with design
tokens on `:root` in [`app/globals.css`](app/globals.css), matching `webetu-web`
rather than introducing Tailwind. Light mode only.

The palette is derived from the sign-in sky. Every token is a stop of
`.login-aurora-sky` at the foot of that file, or one darkened along its own hue
until it could carry text: the blues from its 18-31% band, the neutrals from the
cream at 37-50%, the ember and the amber from 56-81%. Blue carries navigation and
actions, ember marks the one thing being worked on, and the ember has no tint or
border of its own because a pale orange chip is indistinguishable from
`--danger-soft`. `--line-default` and `--line-ads` are meaning rather than chrome:
the Schedule screen tells the operator which WhatsApp line each bar posts on.

## Create a campaign

Use **New campaign** on Campaigns. Enter a name, upload one or more JPEG/PNG
pictures (up to 6 MiB each), add caption variants, choose a time and daily or
weekday recurrence, and select active groups. Groups keep their existing
WhatsApp lines, so the same campaign can post through several lines.

Campaigns start switched off unless **Enabled** is selected. **Advanced settings**
is optional and collapsed: timezone (Africa/Harare by default), tracking and
contact overrides, per-group weekdays/pauses, notes, timeout and failure alerts.
Leaving it untouched creates a complete campaign with working defaults. Picture
previews can be reordered; one picture rotates per scheduled run. The form
survives automatic refreshes and errors. If a save outcome is unknown, editing
locks and **Retry original request** checks the exact submitted payload;
**Check campaign** opens its detail page if creation already completed. Initial
definite refusals and upload failures keep the form editable. A saved campaign
with an unverified schedule is shown as pending while the bot retries automatically.

Creation requires the companion bot patch, live Firestore/R2 modes, console
writes enabled and server-side R2 upload configuration. Older bots show a clear
unavailable reason while the form remains usable as an in-memory draft. See
[integrations/README.md](integrations/README.md#campaign-creation) for installation,
CORS, API contracts and verification. Campaign creation uses the console's Google authentication and existing deployment.

## Saving timeline changes

On Schedule, drag a bar or use its arrow keys, then choose **Save changes**.
Only changed campaigns are saved. Edits change recurring start times and retain
existing weekdays and timezone; overlap warnings remain advisory. Reset discards
the draft. A refresh or failed save keeps unsaved edits, while a conflicting
schedule change asks you to reset to the latest times.

A saved change may show **Scheduler pending** until the bot verifies the gateway
update. Its last-confirmed time stays visible, and the bot retries automatically.
Moving a start into the past does not immediately run the campaign.

Schedule writes require the companion bot update described in
[integrations/README.md](integrations/README.md#recurring-schedule-editing),
`GENAIE_CONFIG_SOURCE=firestore` and the bot's existing write credentials, plus
`CONSOLE_WRITES=1` on the console. Older bots retain a disabled Save button with
a specific explanation. Deploy the bot support first; installation alone does
not change any campaign times.

The caption assistant can add a tracked WhatsApp link during creation or editing:
choose **Add tracked WhatsApp link**, or ask in chat, then select a bot number or
enter a fixed international destination. Review and apply the proposal before
saving. The number is shared by the campaign's variants. Campaign caption cards
show the group-specific posting preview, including its tracked redirect, with the
editable template available separately. This requires the companion bot update
in [Tracked caption links](integrations/README.md#tracked-links-in-caption-creation-editing-and-previews).
