import { requireOperator } from "@/src/lib/auth";
import { mayWrite } from "@/src/lib/workspace-view";
import { ReadOnlyNotice } from "@/app/_components/read-only-notice";
import { sidebarMeta } from "@/src/lib/workspace-view";
import { hasBot, requireWorkspace } from "@/src/lib/workspace";
import { Shell } from "@/app/_components/shell-wrapper";
import { PageHead } from "@/app/_components/ui";
import { NoBotYet } from "@/app/_components/no-bot-yet";
import { ConsoleShell } from '@/app/_components/console-shell';
import { ACCOUNT_WRITES_ENABLED, WRITES_ENABLED } from '@/src/config';
import { SessionBoundary } from '@/app/_components/session-boundary';
import { AccountManager } from '@/app/lines/account-manager';
import { FacebookAccounts } from './facebook-accounts';
import { TelegramAccounts } from './telegram-accounts';

export const dynamic = 'force-dynamic';
// Checking a Facebook sign-in or reading its groups opens a browser on the bot;
// reading a Telegram account's chats can take minutes too.
export const maxDuration = 300;

export default async function ChannelsPage() {
  const operator = await requireOperator();
  const workspace = await requireWorkspace();
  if (!hasBot(workspace)) return <Shell><PageHead title="Channels" subtitle="Where your campaigns post: WhatsApp lines, Facebook accounts and Telegram accounts." />
    <NoBotYet title="No channels yet">A line is a WhatsApp number your bot posts from, so it links to your bot. Create your
      bot first, then add your first line here.</NoBotYet></Shell>;
  const mayChange = await mayWrite("lines", workspace);
  // Account controls must render even if the campaign/membership bridge stalls.
  // Both data sources load independently inside AccountManager.
  return (
    <SessionBoundary uid={operator.uid}><ConsoleShell diagnosticsEnabled counts={{}} operator={{ name: operator.name, meta: await sidebarMeta(operator.email, workspace) }}>
      <ReadOnlyNotice area="lines" />
      <AccountManager writesEnabled={ACCOUNT_WRITES_ENABLED && mayChange} configWrites={WRITES_ENABLED && mayChange} memberReadOnly={!mayChange}>
        <FacebookAccounts writable={WRITES_ENABLED && mayChange} />
        <TelegramAccounts writable={WRITES_ENABLED && mayChange} />
      </AccountManager>
    </ConsoleShell></SessionBoundary>
  );
}
