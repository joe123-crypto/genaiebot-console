import { describe, expect, it } from "vitest";
import {
  channelOf, facebookGroupUrl, isFacebookGroupId, isGroupId, isSideChannelGroupId, isTelegramGroupId, isTelegramLine, isWhatsAppGroupId,
} from "@/src/domains/group-id";
import { shortJid } from "@/src/lib/format";

describe("group ids", () => {
  it("knows the three channels and nothing else", () => {
    for (const jid of ["120363175904566195@g.us", "263771000000-1599925488@g.us"]) {
      expect([isWhatsAppGroupId(jid), isFacebookGroupId(jid), isGroupId(jid), channelOf(jid)]).toEqual([true, false, true, "whatsapp"]);
    }
    for (const jid of ["2770785296278205@facebook", "harare.cars@facebook"]) {
      expect([isWhatsAppGroupId(jid), isFacebookGroupId(jid), isGroupId(jid), channelOf(jid)]).toEqual([false, true, true, "facebook"]);
    }
    for (const jid of ["-1001234567890@telegram", "-42@telegram"]) {
      expect([isWhatsAppGroupId(jid), isFacebookGroupId(jid), isTelegramGroupId(jid), isGroupId(jid), channelOf(jid), isSideChannelGroupId(jid)])
        .toEqual([false, false, true, true, "telegram", true]);
    }
    for (const jid of ["", "abc@g.us", "../x@facebook", "-x@facebook", "1@facebook.com", "1@s.whatsapp.net", "42@telegram", "-1@telegram.org", null, 7]) {
      expect(isGroupId(jid)).toBe(false);
    }
  });

  it("links a Facebook group and shortens both kinds of id", () => {
    expect(facebookGroupUrl("2770785296278205@facebook")).toBe("https://www.facebook.com/groups/2770785296278205/");
    expect(facebookGroupUrl("120363175904566195@g.us")).toBeNull();
    expect(shortJid("2770785296278205@facebook")).toBe("2770785296278205");
    expect(shortJid("120363175904566195@g.us")).toBe("120363175904566195");
    expect(shortJid("-1001234567890@telegram")).toBe("-1001234567890");
    expect([isTelegramLine("tg-shop"), isTelegramLine("default"), isTelegramLine("fb-shop")]).toEqual([true, false, false]);
  });
});
