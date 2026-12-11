import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("@/app/channels/telegram-actions", () => ({
  checkTelegramAction: vi.fn(), disconnectTelegramAction: vi.fn(), loadTelegramLines: vi.fn(), refreshTelegramAction: vi.fn(),
  startTelegramQrAction: vi.fn(), pollTelegramQrAction: vi.fn(), cancelTelegramQrAction: vi.fn(),
  startTelegramSignInAction: vi.fn(), submitTelegramCodeAction: vi.fn(), submitTelegramPasswordAction: vi.fn(),
}));
import { TelegramAccounts } from "@/app/channels/telegram-accounts";
import { ConnectTelegramFields, EMPTY_TELEGRAM_CONNECT, connectRefusal } from "@/app/channels/connect-telegram-dialog";
import { ChannelBadge } from "@/app/_components/channel-badge";
import type { TelegramLine } from "@/src/lib/telegram-types";

const line: TelegramLine = { line: "tg-shop1", name: "shop1", telegramUserId: "777", phone: "+263771111111", hasSession: true,
  signedIn: false, checkedAt: "2026-12-10T08:00:00Z", error: "Telegram signed this account out (SESSION_REVOKED).",
  groupsRefreshedAt: "2026-12-10T08:01:00Z", groupCount: 12 };
const render = (node: React.ReactNode) => renderToStaticMarkup(node);

describe("the Channels page's Telegram band", () => {
  it("shows each account's state, chats and why it stopped", () => {
    const html = render(<TelegramAccounts initial={{ availability: "on", lines: [line] }} writable />);
    expect(html).toContain("Telegram accounts");
    expect(html).toContain("+263771111111");
    expect(html).toContain("Signed out");
    expect(html).toContain("SESSION_REVOKED");
    expect(html).toContain("Refresh chats");
    expect(html).toContain("Connect a Telegram account");
  });

  it("says when the bot has Telegram off or cannot do it", () => {
    expect(render(<TelegramAccounts initial={{ availability: "off", lines: [] }} writable />)).toContain("isn&#x27;t turned on");
    expect(render(<TelegramAccounts initial={{ availability: "unsupported", lines: [] }} writable />)).toContain("Update the bot");
  });

  it("walks the sign-in one step at a time", () => {
    const fields = (step: "phone" | "code" | "password", extra = {}) => render(
      <ConnectTelegramFields draft={{ ...EMPTY_TELEGRAM_CONNECT, step, ...extra }} onChange={() => {}} disabled={false} />);
    expect(fields("phone")).toContain("Phone number");
    expect(fields("code", { sent: "Telegram sent a code in the Telegram app." })).toContain("Telegram sent a code in the Telegram app.");
    const resendable = (extra = {}) => render(<ConnectTelegramFields onResend={() => {}} onChange={() => {}} disabled={false}
      draft={{ ...EMPTY_TELEGRAM_CONNECT, step: "code", sent: "Telegram sent a code.", ...extra }} />);
    expect(resendable({ next: "by SMS" })).toContain("Send it by SMS instead");
    expect(resendable({ next: "by SMS", resendAt: Date.now() + 30_000 })).toMatch(/You can ask in (29|30|31) s/);
    expect(resendable({ next: null })).not.toContain("Send it by SMS");
    expect(resendable({ next: null })).toContain("no other code delivery route");
    const password = fields("password", { hint: "pet" });
    expect(password).toContain('type="password"');
    expect(password).toContain("Hint: pet");
  });

  it("refuses a new Connect under a name already in use, but not a Reconnect", () => {
    const lines = [{ line: "tg-shop1" }];
    expect(connectRefusal({ ...EMPTY_TELEGRAM_CONNECT, name: "shop1" }, lines)).toMatch(/tg-shop1 already exists/);
    expect(connectRefusal({ ...EMPTY_TELEGRAM_CONNECT, name: "shop1", fixedName: true }, lines)).toBeNull();
    expect(connectRefusal({ ...EMPTY_TELEGRAM_CONNECT, name: "shop2" }, lines)).toBeNull();
    expect(connectRefusal({ ...EMPTY_TELEGRAM_CONNECT, step: "code", name: "shop1" }, lines)).toBeNull();
  });

  it("badges Telegram chats", () => {
    expect(render(<ChannelBadge jid="-1001234567890@telegram" />)).toContain("Telegram");
  });
});
