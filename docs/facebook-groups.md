# Facebook group posting (test build)

This lets a user connect their own Facebook account and post ads, as text plus images, into the Facebook groups they belong to. For now it runs from the command line only; the console has no UI for it yet.

- Client: `src/lib/facebook-groups/unipile.mjs`
- Command-line tool: `scripts/facebook-groups.mjs`
- Tests: `tests/facebook-groups-unipile.test.ts`

## Why Unipile

Meta removed group publishing from the Graph API in v19 (2024). `publish_to_groups` now fails with "Invalid Scopes", and there is no official way to post into a group.

[Unipile](https://developer.unipile.com/v2.0/docs/facebook-groups) is a paid hosted API that does it through the user's own account:
- The user signs in on a hosted page. That page also handles 2FA and Facebook checkpoints.
- Unipile then searches the account's groups and posts into them as that account.

Cost is billed per connected account: a 7-day free trial, then €49/month for 1–10 accounts.

**Risk:** Unipile is not a Meta partner, so posting this way breaks Meta's terms.
- Facebook restricts or locks accounts that post the same text into many groups, post at regular intervals, or are new.
- Unipile advises 10–50 requests per account per day and never retrying a failed login automatically.

The tool's defaults follow that advice:
- **Group cap:** at most 5 groups per run.
- **Gap:** 180 s (±20%) between groups, and never less than 60 s.
- **No retries:** nothing is retried.
- **Stops early:** the run stops at the first rate limit or sign-in error.

## Setup

1. Create a Unipile account; the trial is enough.
2. Create an API key.
3. Add the key to `.env.local`:

```sh
UNIPILE_API_KEY=...
# UNIPILE_BASE_URL=https://api.unipile.com/v2   # the default
```

## Commands

```sh
alias fbg='node --env-file=.env.local scripts/facebook-groups.mjs'

fbg connect                                   # prints a sign-in link, waits on http://localhost:8765/connected
fbg accounts                                  # acc_… ids and status; flags ones that need `reconnect`
fbg reconnect --account acc_xxx               # same account id after signing in again
fbg groups --account acc_xxx --keywords harare
fbg post --account acc_xxx --group 123 --text "Ad text" --image ad.jpg --dry-run
fbg post --account acc_xxx --group 123,456 --text-file ad.txt --image ad.jpg --gap 240
fbg draft --account acc_xxx --draft-id d_xxx  # when a post came back "not confirmed yet"
```

- **Images:** jpg, png or webp, up to 10 MB each. `--image` can be repeated.
- **Results:** every post attempt is appended to `.facebook-groups/posts.jsonl`, which is gitignored.
- **202 answers:** a 202 means Facebook has not confirmed the post yet. Check it with `draft`. Never post again, or the group may get the ad twice.

## Known gaps

The first two are still to confirm during the first live test.

- **`localhost` redirect:** `connect` sends Unipile `http://localhost:<port>/connected` as `redirect_uri`, and it is not known whether Unipile accepts it. If it doesn't, the link still works: sign in, then find the new account with `accounts`.
- **Images:** it is not confirmed that base64 image attachments appear on Facebook group posts.
- **Drafts:** Unipile documents its "Resolve a Post Draft" endpoint (`GET /{account}/posts/drafts/{id}`) for LinkedIn only.
- **Group listing:** groups can only be searched by name. Keywords are required, and there is no "all my groups" call.
- **Pages:** not supported. Pages can still be posted to through Meta's official Graph API.

## For the console integration later

- Keep the Unipile `accountId` per workspace in Firestore. It survives a reconnect.
- Add an API route that calls `createConnectLink`. Use a console URL as `redirect_uri` and the workspace id in `state`, and check `state` when the redirect comes back.
- Post from server-side jobs using the same client, with the same pacing and stop rules as the tool.
- Show accounts whose status is `disconnected` or `partial` as needing sign-in.
- Keep the API key server-side only.
