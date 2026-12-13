'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FacebookMark, TelegramMark, WhatsAppMark } from '@/app/_components/channel-badge';
import { FacebookAccounts } from '@/app/channels/facebook-accounts';
import { TelegramAccounts } from '@/app/channels/telegram-accounts';
import { confirmOnboardingChannelAction } from '../actions';
import { FirstLineLink } from './first-line-link';

type Channel = 'whatsapp' | 'facebook' | 'telegram';
const CHANNELS = [
  { id: 'facebook', label: 'Facebook', Icon: FacebookMark },
  { id: 'telegram', label: 'Telegram', Icon: TelegramMark },
  { id: 'whatsapp', label: 'WhatsApp', Icon: WhatsAppMark },
] as const;

export function FirstChannelLink({ writesEnabled, configWrites, linkedAccountIds, defaultName }: {
  writesEnabled: boolean; configWrites: boolean; linkedAccountIds?: readonly string[]; defaultName: string;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Channel | null>(null);
  const active = useRef<Channel | null>(null);
  const [connected, setConnected] = useState(false);
  const [warning, setWarning] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const lastConnection = useRef<{ channel: 'facebook' | 'telegram'; line: string; warning?: string } | null>(null);
  const confirming = useRef(false);
  const complete = useCallback(async (channel: 'facebook' | 'telegram', line: string, warning?: string) => {
    if (active.current !== channel || confirming.current) return;
    lastConnection.current = { channel, line, warning };
    confirming.current = true;
    try {
      const outcome = await confirmOnboardingChannelAction(channel, line);
      if (active.current !== channel) return;
      if (outcome.ok) { setError(null); setWarning(warning); setConnected(true); }
      else setError(outcome.detail);
    } catch { if (active.current === channel) setError('Your connection could not be confirmed. Try again.'); }
    finally { confirming.current = false; }
  }, []);
  const facebookConnected = useCallback((line: string, warning?: string) => complete('facebook', line, warning), [complete]);
  const telegramConnected = useCallback((line: string, warning?: string) => complete('telegram', line, warning), [complete]);
  useEffect(() => {
    if (!connected || warning) return;
    const timer = setTimeout(() => router.replace('/onboarding'), 1500);
    return () => clearTimeout(timer);
  }, [connected, warning, router]);

  return <>
    <section className="card card-pad">
      <h2 className="card-title">Choose a channel</h2>
      <div className="onboarding-channel-options" role="group" aria-label="Choose a channel">
        {CHANNELS.map(({ id, label, Icon }) => <button type="button" key={id}
          className={`onboarding-channel-option channel-${id}`} aria-pressed={selected === id} disabled={connected}
          onClick={() => { active.current = id; setSelected(id); setError(null); }}>
          <Icon size={30} /><span>{label}</span>
        </button>)}
      </div>
      <p className="card-note">Connect one to get started. You can add more channels later.</p>
    </section>
    {error ? <div className="banner" role="alert">{error}{' '}
      <button type="button" className="btn" onClick={() => {
        const last = lastConnection.current;
        if (last) void complete(last.channel, last.line, last.warning);
      }}>Retry confirmation</button></div> : null}
    {connected ? <section className="card card-pad"><h2 className="card-title">Your channel is connected</h2>
      {warning ? <p role="alert">{warning}</p> : <p role="status">Taking you to the next step…</p>}
      <button type="button" className="btn btn-primary" onClick={() => router.replace('/onboarding')}>Continue</button>
    </section> : selected === 'whatsapp' ?
      <FirstLineLink writesEnabled={writesEnabled} configWrites={configWrites} linkedAccountIds={linkedAccountIds}
        autoCreateFirstLine initialAccountName={defaultName} nextHref="/onboarding" />
      : selected && !configWrites ? <section className="card card-pad"><p>This console cannot connect accounts right now. Try again when connections are available.</p></section>
      : selected === 'facebook' ? <FacebookAccounts writable={configWrites} onboarding={{ defaultName, onConnected: facebookConnected }} />
      : selected === 'telegram' ? <TelegramAccounts writable={configWrites} onboarding={{ defaultName, onConnected: telegramConnected }} /> : null}
  </>;
}
