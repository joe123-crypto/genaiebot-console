/** What the bot's Telegram route (`POST /internal/console/telegram`) answers. */
export type TelegramLine = {
  line: string;
  name: string;
  telegramUserId: string | null;
  phone: string | null;
  hasSession: boolean;
  signedIn: boolean;
  checkedAt: string | null;
  error: string | null;
  groupsRefreshedAt: string | null;
  groupCount: number;
};

/** Whether this workspace's bot can do Telegram at all. */
export type TelegramAvailability = "on" | "off" | "unsupported";

export type TelegramLinesView =
  | { availability: "on"; lines: TelegramLine[] }
  | { availability: "off" | "unsupported"; lines: [] }
  | { availability: "error"; lines: []; detail: string };

export const TELEGRAM_LINE_ID = /^tg-[a-z0-9][a-z0-9_-]{0,39}$/;
/** The name part of a Telegram line, as the bot's `telegram_lines.line_id_for` takes it. */
export const TELEGRAM_LINE_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** International format, as the bot's `telegram_lines.normalise_phone` leaves it. */
export const TELEGRAM_PHONE = /^\+[1-9][0-9]{6,14}$/;

/** `+263 77 123-4567` or `00263…` -> `+263771234567`; null when it is not a phone number. */
export function normaliseTelegramPhone(raw: string): string | null {
  let digits = raw.replace(/[\s().-]/g, "");
  if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;
  return TELEGRAM_PHONE.test(digits) ? digits : null;
}
