/**
 * Turn the Facebook cookies a person pastes into the Connect dialog into the
 * Playwright storage state the bot stores for a Facebook line.
 *
 * Three shapes are accepted, because people copy them from different places:
 *   - the two values on their own (`c_user` and `xs`, from DevTools);
 *   - a Cookie header: `c_user=…; xs=…; datr=…`;
 *   - a cookie-extension export (Cookie-Editor, EditThisCookie): a JSON array
 *     of `{name, value, domain, path, expirationDate, httpOnly, secure, sameSite}`.
 *
 * Only facebook.com cookies are kept. `c_user` (the signed-in user id) and `xs`
 * (the session secret) are required; anything else Facebook set, such as `datr`
 * and `fr`, is passed on because it makes the session look like the browser it
 * came from. Pure: the values are never logged or stored here.
 */
import { facebookOnly, sessionUser } from "@/src/lib/facebook-groups/session.mjs";

export const MAX_PASTE_BYTES = 64 * 1024;
/** The bot's own rule for a line name (`fb-<name>`). */
export const FACEBOOK_LINE_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export type StorageCookie = {
  name: string; value: string; domain: string; path: string;
  expires: number; httpOnly: boolean; secure: boolean; sameSite: "None" | "Lax" | "Strict";
};
export type FacebookStorageState = { cookies: StorageCookie[]; origins: [] };
export type ParsedSession = { ok: true; state: FacebookStorageState; userId: string } | { ok: false; error: string };

export type CookieInput =
  | { kind: "pair"; cUser: string; xs: string }
  | { kind: "paste"; text: string };

const COOKIE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
// Cookie values are printable ASCII without separators; xs carries %3A etc.
const COOKIE_VALUE = /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]{1,4096}$/;

function cookie(name: string, value: string, extra: Partial<StorageCookie> = {}): StorageCookie {
  return {
    name, value, domain: ".facebook.com", path: "/", expires: -1,
    httpOnly: name !== "c_user", secure: true, sameSite: "None", ...extra,
  };
}

function sameSite(value: unknown): StorageCookie["sameSite"] {
  const text = typeof value === "string" ? value.toLowerCase() : "";
  return text === "lax" ? "Lax" : text === "strict" ? "Strict" : "None";
}

function fromHeader(text: string): StorageCookie[] | string {
  const cookies: StorageCookie[] = [];
  for (const part of text.replace(/^cookie:\s*/i, "").split(";")) {
    const piece = part.trim();
    if (!piece) continue;
    const at = piece.indexOf("=");
    if (at <= 0) return "That doesn't look like cookies. Paste name=value pairs separated by semicolons, or an export.";
    cookies.push(cookie(piece.slice(0, at).trim(), piece.slice(at + 1).trim()));
  }
  return cookies;
}

function fromExport(value: unknown): StorageCookie[] | string {
  const list = Array.isArray(value) ? value
    : value && typeof value === "object" && Array.isArray((value as { cookies?: unknown }).cookies) ? (value as { cookies: unknown[] }).cookies
    : null;
  if (!list) return "The export should be a list of cookies.";
  const cookies: StorageCookie[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") return "The export has an entry that isn't a cookie.";
    const c = item as Record<string, unknown>;
    if (typeof c.name !== "string" || typeof c.value !== "string") return "The export has a cookie without a name or value.";
    const domain = typeof c.domain === "string" ? c.domain : ".facebook.com";
    const expires = typeof c.expirationDate === "number" ? Math.floor(c.expirationDate)
      : typeof c.expires === "number" ? Math.floor(c.expires) : -1;
    cookies.push(cookie(c.name, c.value, {
      domain: domain.startsWith(".") || domain === "facebook.com" ? (domain.startsWith(".") ? domain : `.${domain}`) : domain,
      path: typeof c.path === "string" && c.path.startsWith("/") ? c.path : "/",
      expires: expires > 0 ? expires : -1,
      httpOnly: typeof c.httpOnly === "boolean" ? c.httpOnly : c.name !== "c_user",
      secure: true,
      sameSite: sameSite(c.sameSite),
    }));
  }
  return cookies;
}

export function parseFacebookCookies(input: CookieInput): ParsedSession {
  let cookies: StorageCookie[] | string;
  if (input.kind === "pair") {
    cookies = [cookie("c_user", input.cUser.trim()), cookie("xs", input.xs.trim())];
  } else {
    const text = input.text.trim();
    if (!text) return { ok: false, error: "Paste your Facebook cookies first." };
    if (new TextEncoder().encode(text).byteLength > MAX_PASTE_BYTES) return { ok: false, error: "That is far more than a Facebook sign-in. Paste only facebook.com's cookies." };
    if (text.startsWith("[") || text.startsWith("{")) {
      let value: unknown;
      try { value = JSON.parse(text); } catch { return { ok: false, error: "The export isn't valid JSON. Copy it again from the extension." }; }
      cookies = fromExport(value);
    } else {
      cookies = fromHeader(text);
    }
  }
  if (typeof cookies === "string") return { ok: false, error: cookies };
  const state = facebookOnly({ cookies, origins: [] }) as { cookies: StorageCookie[] };
  // One of each name: a later duplicate (another path or subdomain) loses.
  const seen = new Set<string>();
  // An empty value is a field left blank: reported below as that cookie missing.
  const kept = state.cookies.filter((c) => c.value !== "" && !seen.has(c.name) && (seen.add(c.name), true));
  if (kept.some((c) => !COOKIE_NAME.test(c.name) || !COOKIE_VALUE.test(c.value))) {
    return { ok: false, error: "A cookie value has characters a cookie can't have. Copy the value again, without quotes or spaces." };
  }
  const cUser = kept.find((c) => c.name === "c_user");
  if (!cUser) return { ok: false, error: "The c_user cookie is missing. It's only there while you're signed in to facebook.com." };
  if (!/^\d{1,20}$/.test(cUser.value)) return { ok: false, error: "c_user should be a number: the signed-in account's id." };
  if (!kept.some((c) => c.name === "xs")) return { ok: false, error: "The xs cookie is missing. Copy both c_user and xs." };
  const userId = sessionUser({ cookies: kept });
  return { ok: true, state: { cookies: kept, origins: [] }, userId };
}
