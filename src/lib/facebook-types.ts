/** What the bot's Facebook route (`POST /internal/console/facebook`) answers. */
export type FacebookLine = {
  line: string;
  name: string;
  facebookUserId: string | null;
  hasSession: boolean;
  signedIn: boolean;
  checkedAt: string | null;
  error: string | null;
  groupsRefreshedAt: string | null;
  groupCount: number;
};

export type FacebookGroupRow = { jid: string; id: string; name: string; url: string | null; saved: boolean };

/** Whether this workspace's bot can do Facebook at all. */
export type FacebookAvailability = "on" | "off" | "unsupported";

export type FacebookLinesView =
  | { availability: "on"; lines: FacebookLine[] }
  | { availability: "off" | "unsupported"; lines: [] }
  | { availability: "error"; lines: []; detail: string };

export const FACEBOOK_LINE_ID = /^fb-[a-z0-9][a-z0-9_-]{0,39}$/;
