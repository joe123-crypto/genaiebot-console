import { lineAvailabilities } from "@/src/domains/line-availability";
import type { HomeChannelStatus, ChannelReading } from "@/src/domains/home-channel-status";
import type { FacebookLine } from "@/src/lib/facebook-types";
import type { TelegramLine } from "@/src/lib/telegram-types";
import type { WhatsAppAccount } from "@/src/lib/account-types";

export const facebookLine = (extra: Partial<FacebookLine> = {}): FacebookLine => ({
  line: "fb-shop", name: "Shop", facebookUserId: "123", hasSession: true, signedIn: true,
  checkedAt: null, error: null, groupsRefreshedAt: null, groupCount: 12, ...extra,
});
export const telegramLine = (extra: Partial<TelegramLine> = {}): TelegramLine => ({
  line: "tg-shop", name: "Shop", telegramUserId: "123", phone: null, hasSession: true, signedIn: true,
  checkedAt: null, error: null, groupsRefreshedAt: null, groupCount: 8, ...extra,
});
export const whatsappAccount = (id: string, extra: Partial<WhatsAppAccount> = {}) => ({
  id, enabled: true, linked: true, running: true, connected: true, ...extra,
} as WhatsAppAccount);
export const disabledChannel: ChannelReading = { health: "live", availability: "off", lines: [] };
export function homeStatus(): HomeChannelStatus {
  const summaries = [{ id: "default", groupCount: 100 }, { id: "ads", groupCount: 13 }];
  return {
    whatsapp: {
      map: lineAvailabilities({ observedAt: "2026-12-15T02:00:00Z", accounts: [
        whatsappAccount("default"), whatsappAccount("ads", { connected: false }),
      ] }, summaries),
      summaries, accountsHealth: "live", summariesHealth: "live",
    },
    facebook: { health: "live", availability: "on", lines: [facebookLine()] },
    telegram: { health: "live", availability: "on", lines: [telegramLine(), telegramLine({ line: "tg-other", groupCount: 7, signedIn: false })] },
  };
}
