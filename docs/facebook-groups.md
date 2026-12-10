# Facebook group posting (test build)

This lets a user connect their own Facebook account and post ads, as text plus images, into the Facebook groups they belong to. For now it runs from the command line only; the console has no UI for it yet.

Meta removed group publishing from the Graph API in v19 (2024). `publish_to_groups` now fails with "Invalid Scopes", so there is no official way to post into a group. There are two drivers behind the same commands:

| Driver | File | Cost | How it works |
|---|---|---|---|
| `browser` (default) | `src/lib/facebook-groups/browser.mjs` | Free | Playwright drives a real Chromium that is signed in as the user. |
| `unipile` | `src/lib/facebook-groups/unipile.mjs` | 7-day trial, then €49/month | [Unipile](https://developer.unipile.com/v2.0/docs/facebook-groups)'s hosted API posts as the user. |

- Command-line tool: `scripts/facebook-groups.mjs`
- Tests: `tests/facebook-groups-unipile.test.ts`. The browser driver was exercised against a fake Facebook page, not against facebook.com.

## Risk

Both drivers break Meta's terms.
- Facebook restricts or locks accounts that post the same text into many groups, post at regular intervals, or are new.
- Use a test account first.

The tool's defaults keep posting slow and small:
- **Group cap:** at most 5 groups per run.
- **Gap:** 180 s (±20%) between groups, and never less than 60 s.
- **No retries:** nothing is retried.
- **Stops early:** the run stops at the first sign-in, checkpoint, block or rate-limit error.

## Browser driver (default)

One-time setup: `npx playwright install chromium`.

```sh
alias fbg='node --env-file-if-exists=.env.local scripts/facebook-groups.mjs'

fbg connect --account shop1        # a Chromium window opens: sign in, pass any 2FA/checkpoint
fbg accounts                       # each account and whether its session is still signed in
fbg groups --account shop1         # every group the account joined (from facebook.com/groups/joins)
fbg groups --account shop1 --keywords harare
fbg post --account shop1 --group 123456 --text-file ad.txt --image ad.jpg --dry-run
fbg post --account shop1 --group 123456,harare.cars --text-file ad.txt --image ad.jpg
```

- **Sessions:** each account is a Chromium profile under `.facebook-groups/profiles/<name>/`, created with mode 700. It holds a live Facebook session, so treat it like a password. The folder is gitignored.
- **Headless by default:** `post` and `groups` run without a window. Add `--headed` to watch them.
- **Dry runs:** `--dry-run` opens each group, types the text, attaches the images and stops before clicking Post. It saves a screenshot under `.facebook-groups/screenshots/`. Run this first on real Facebook: it shows whether the locators still match.
- **Results:** a post reports `posted`, or `submitted, waiting for a group admin to approve it` when the group reviews posts. The tool cannot get a link to the new post, so it logs the group URL.
- **Failures:** a failed step saves a screenshot, and its path is in the error message and in `.facebook-groups/posts.jsonl`.
- **Language:** the locators assume Facebook's English interface: "Write something…", "Photo/video" and "Post".
- **When Facebook changes its markup:** the fix is in `postToGroup` and `readGroupLinks` in `browser.mjs`.
- **Profile locking:** a profile can only be open in one run at a time.

## Unipile driver

Add `UNIPILE_API_KEY=...` to `.env.local`, then pass `--driver unipile` or set `FB_DRIVER=unipile`.

```sh
fbg --driver unipile connect                 # prints a sign-in link, waits on http://localhost:8765/connected
fbg --driver unipile accounts
fbg --driver unipile groups --account acc_xxx --keywords harare   # keywords are required
fbg --driver unipile post --account acc_xxx --group 123 --text "Ad" --image ad.jpg
fbg --driver unipile draft --account acc_xxx --draft-id d_xxx     # after "not confirmed yet"
```

Still to confirm, because Unipile was never live-tested:
- whether Unipile accepts `localhost` as the `redirect_uri`;
- whether base64 image attachments appear on group posts;
- whether "Resolve a Post Draft" works for Facebook (Unipile documents it for LinkedIn only).

## Handing an account to a workspace's bot

The bot posts campaigns to Facebook groups itself, with a session pushed from here. In genaebot this is behind `GENAIE_FACEBOOK_GROUPS=1`; see `workspace/docs/facebook-groups.md` there.

```sh
fbg connect --account shop1                          # sign in here first
fbg push --account shop1 --workspace <workspace id>  # becomes line fb-shop1 on that bot
```

- **What is sent:** only the facebook.com and fbcdn.net cookies and storage from the profile. Other sites' sign-ins in the same profile stay here.
- **What it needs:** the bot's token. That is `FBG_BOT_TOKEN` when set: the bot's own `CONSOLE_API_TOKEN`, which the original `gateway` service needs because its token is not derived. Otherwise it is derived from `BOT_TOKEN_SECRET`, as for `scripts/workspace-admin.mjs token`. It also needs the bot's address: either `--bot https://…` or `FIREBASE_*` so it can read the workspace registry.
- **Line name:** `--line` names the line differently from the local profile. Names are lower-case.
- **When the bot reports the line signed out:** Facebook may challenge a session that suddenly comes from Railway's data centre. Run `connect` (pass the check in the window), then `push` again.

The console UI for lines, group refresh and group picking comes in the next phase. Until then, a session push works from here, and everything else goes through the bot's `POST /internal/console/facebook` route.

## For the console integration later

- **Server memory:** the browser driver needs Chromium on the server, roughly 300 MB per running account. It also needs one persistent profile folder per connected account, for example on a Railway volume.
- **Signing in from the console:** sign-in currently happens in a visible window on the machine running the tool. A web flow could stream that window, or import the user's cookies.
- **Records:** store per workspace in Firestore which driver and account (profile name or Unipile `acc_…`) each Facebook line uses.
- **Posting jobs:** keep the pacing and stop rules from `post` in `scripts/facebook-groups.mjs`.

## In the console

The Lines page is now **Channels** (`/channels`; `/lines` redirects there). Below
the WhatsApp lines, a **Facebook accounts** band lists each Facebook line on the
workspace's bot with its sign-in state, group count, and when they were last
read and checked.

- **Connect a Facebook account** asks for a name and the account's `c_user`
  and `xs` cookies (or a pasted Cookie header / cookie-extension export). The
  console turns them into a storage state (`src/domains/facebook-cookies.ts`),
  sends it to the bot (`op: "session"`), then runs `check` and `refresh`. The
  cookies are never logged, stored in Firestore or returned to the browser.
- **Check sign-in**, **Refresh groups**, **Reconnect** and **Disconnect** map to
  the bot's `check`, `refresh`, `session` and `remove` operations. Check and
  Refresh open Chromium on the bot, so the page allows them up to 5 minutes.
- If the bot answers 503 "not enabled" the band says Facebook is off; if the
  route is missing it asks for a bot update.

Facebook groups (`<id>@facebook`) appear on Groups and in campaign pickers with
a Facebook badge. They have no tier or daily cap (one post a day per group, 10
per account), cannot be left from the console, and show "Signed out" when their
account's sign-in stops working. Home stacks a warning for any Facebook account
that is signed out or disconnected.
