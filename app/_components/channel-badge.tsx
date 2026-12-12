import { MessageCircle } from "lucide-react";
import { channelOf, type GroupChannel } from "@/src/domains/group-id";

export function WhatsAppMark({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18a8 8 0 0 1-4.1-1.1l-.5-.3-2.7.7.7-2.6-.3-.5A8 8 0 1 1 12 20Z" />
    <path fill="currentColor" d="M8.2 6.8c-.4 0-1.2.7-1.2 1.8 0 2 3.2 6.2 6.8 7.2 1 .3 2.2-.4 2.5-1.1.2-.4.2-.8.1-.9l-2.2-1.1c-.3-.1-.5 0-.7.3l-.7.8c-.2.2-.4.1-.7 0a8.2 8.2 0 0 1-3.4-3c-.2-.3-.2-.5 0-.7l.6-.7c.2-.2.2-.5.1-.7l-.9-2c-.1-.2-.2-.3-.5-.3Z" />
  </svg>;
}

/** Facebook's "f", drawn here: lucide no longer ships brand icons. */
export function FacebookMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="facebook-mark">
      <path fill="currentColor" d="M13.5 21v-7.5H16l.4-3h-2.9V8.6c0-.9.3-1.5 1.5-1.5h1.6V4.4c-.3 0-1.2-.1-2.3-.1-2.3 0-3.8 1.4-3.8 3.9v2.3H8v3h2.5V21h3z" />
    </svg>
  );
}

/** Telegram's paper plane, drawn here for the same reason. */
export function TelegramMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" className="telegram-mark">
      <path fill="currentColor" d="M21.4 4.2 2.9 11.3c-1.3.5-1.2 1.2-.2 1.5l4.7 1.5 1.8 5.6c.2.6.1.9.8.9.5 0 .7-.2 1-.5l2.3-2.2 4.8 3.5c.9.5 1.5.2 1.7-.8l3.1-14.7c.3-1.3-.5-1.9-1.5-1.4zM8.6 14l9.2-5.8c.4-.3.8-.1.5.2l-7.6 6.9-.3 3.2L8.6 14z" />
    </svg>
  );
}

const LABEL: Record<GroupChannel, string> = { whatsapp: "WhatsApp", facebook: "Facebook", telegram: "Telegram" };

/**
 * Which channel a group (or line) posts through. Every group row carries one,
 * so a list that mixes channels can be read at a glance.
 */
export function ChannelBadge({ jid, channel, compact = false }: { jid?: string; channel?: GroupChannel; compact?: boolean }) {
  const which = channel ?? (jid ? channelOf(jid) : "whatsapp");
  return (
    <span className={`channel-badge channel-${which}`} title={compact ? LABEL[which] : undefined}>
      {which === "facebook" ? <FacebookMark size={12} />
        : which === "telegram" ? <TelegramMark size={12} />
        : <MessageCircle size={12} aria-hidden="true" />}
      {compact ? <span className="sr-only">{LABEL[which]}</span> : LABEL[which]}
    </span>
  );
}
