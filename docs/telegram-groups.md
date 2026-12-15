# Telegram accounts in the console

Campaigns can post into Telegram chats through a connected Telegram **user account**, beside WhatsApp
lines and Facebook accounts. The bot does the work. Its design, limits and storage are in the
genaebot repository at `workspace/docs/telegram-groups.md`.

## What the bot needs first

On the bot's Railway service:

- `GENAIE_TELEGRAM_GROUPS=1`
- `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`, from <https://my.telegram.org> → API development tools,
  registered once by the operator

Until these are set, the Channels page says Telegram posting isn't turned on. A bot from before
Telegram support says its version can't post to Telegram yet.

## Connecting an account

**Channels → Telegram accounts → Connect a Telegram account:**

1. Enter a name for the account (it becomes line `tg-<name>`) and choose **Show QR code**.
2. On a device already signed in to Telegram, open **Settings → Devices → Link Desktop Device**.
   Scan the QR code and approve the sign-in. The console checks every five seconds and refreshes
   expired codes automatically. A QR attempt expires after 15 minutes; close it to cancel.
3. If the account has two-step verification, enter its password. The hint is shown.

**Use a phone code** retains the phone-number flow. Telegram reports the delivery route; this is
not confirmation that a code arrived. A resend is offered only when Telegram provides another
route. If there is none or the code does not arrive, choose **Use a QR code instead**.

QR images are generated inside the console. Login tokens and sessions are never logged or sent
through an external QR-image service. Deploy the bot's QR support before the console.

Once signed in, the band reads every chat the account can post in, as a request of its own (it can
take minutes for a large account, and the sign-in step already used part of the page's 300 s). A
new Connect under a name already in use is refused; Reconnect is how an existing account signs in
again. The bot also reads the chats again by itself before posting when its list is over three days
old, so Refresh chats is only needed to see newly joined chats sooner. Those are groups and supergroups where it
may write with links, and channels it runs with the right to post. They appear on **Groups** with a
Telegram badge, ready to add to campaigns.

The code and password go from the server action to the bot and nowhere else. The console never
stores them, logs them or sends them back to the browser. The bot keeps only the session, on its
volume.

## Where Telegram shows up

| Place | What it shows |
|---|---|
| Channels | one card per account: sign-in state, chat count, Check sign-in, Refresh chats, Reconnect, Disconnect |
| Groups | Telegram chats with a badge, "1 a day" in the cap column, Signed out when the account is |
| Campaigns | "+ N on Telegram" beside the WhatsApp count; a "Telegram chats" figure on the campaign page |
| Home / Schedule | group/chat and connected-account totals with a Telegram breakdown, refreshed every 30 seconds; a warning card when an account is signed out or disconnected |

Send-safety warnings and the timeline stay WhatsApp-only. The bot reports Telegram counts in
`telegramCount` / `telegramAccounts`, apart from `targetCount` / `accounts`.

## Code

| File | What it is |
|---|---|
| `src/lib/telegram-client.ts` | the bot route `POST /internal/console/telegram` |
| `src/lib/telegram-types.ts` | the line shape, ids, phone normalising |
| `app/channels/telegram-actions.ts` | server actions, guarded by `writeDenial(operator, "lines")` |
| `app/channels/telegram-accounts.tsx` | the Channels band |
| `app/channels/connect-telegram-dialog.tsx` | the three-step sign-in fields |
| `src/domains/group-id.ts` | `TELEGRAM_GROUP_ID`, `isTelegramGroupId`, `isSideChannelGroupId`, `channelOf` |

Group activity and member metrics currently come from WhatsApp observations only.
The Groups page requests these metrics for visible WhatsApp rows; Telegram and
Facebook rows show unavailable observations rather than zero activity. Mixed-channel
metrics requests are accepted by the bot, so they do not block WhatsApp refreshes.
