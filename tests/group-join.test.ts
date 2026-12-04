import { describe, expect, it } from "vitest";
import { canJoinOnLine, groupInviteCode } from "@/src/domains/group-join";
import type { WhatsAppAccount } from "@/src/lib/account-types";

const code = "AbCdEfGhIjKlMnOpQrStUv";
describe("group invitations", () => {
  it("extracts the code from normal shared links without fetching the URL", () => {
    for (const suffix of ["", "/", "?mode=gi_t", "?utm_source=share"])
      expect(groupInviteCode(` https://chat.whatsapp.com/${code}${suffix} `)).toBe(code);
  });
  it("rejects JIDs, unrelated hosts, credentials, fragments and malformed input", () => {
    for (const value of [null, {}, "120363123@g.us", code, `http://chat.whatsapp.com/${code}`,
      `https://chat.whatsapp.com.evil.test/${code}`, `https://evil.test/${code}`, `https://user@chat.whatsapp.com/${code}`,
      `https://chat.whatsapp.com:444/${code}`, `https://chat.whatsapp.com/${code}#secret`,
      `https://chat.whatsapp.com/${code}/extra`, `https://chat.whatsapp.com/short`,
      `https://chat.whatsapp.com/../${code}`, `https://chat.whatsapp.com/ab%2F${code}`,
      `https://chat.whatsapp.com/\\${code}`, `https://chat.whatsapp.com/\n${code}`, "x".repeat(1025)]) {
      expect(groupInviteCode(value), String(value)).toBeNull();
    }
  });
});

const active = { id: "ads", configured: true, enabled: true, linked: true, running: true, connected: true } as WhatsAppAccount;
it("requires positive live status for every part of line availability", () => {
  expect(canJoinOnLine(active)).toBe(true);
  for (const key of ["enabled", "linked", "running", "connected"] as const)
    for (const value of [false, null, undefined]) expect(canJoinOnLine({ ...active, [key]: value })).toBe(false);
  expect(canJoinOnLine({ ...active, configured: false })).toBe(false);
  expect(canJoinOnLine({ ...active, deletionPending: true })).toBe(false);
});
