import { describe, expect, it } from "vitest";
import { channelOf, facebookGroupUrl, isFacebookGroupId, isGroupId, isWhatsAppGroupId } from "@/src/domains/group-id";
import { shortJid } from "@/src/lib/format";

describe("group ids", () => {
  it("knows both channels and nothing else", () => {
    for (const jid of ["120363175904566195@g.us", "263771000000-1599925488@g.us"]) {
      expect([isWhatsAppGroupId(jid), isFacebookGroupId(jid), isGroupId(jid), channelOf(jid)]).toEqual([true, false, true, "whatsapp"]);
    }
    for (const jid of ["2770785296278205@facebook", "harare.cars@facebook"]) {
      expect([isWhatsAppGroupId(jid), isFacebookGroupId(jid), isGroupId(jid), channelOf(jid)]).toEqual([false, true, true, "facebook"]);
    }
    for (const jid of ["", "abc@g.us", "../x@facebook", "-x@facebook", "1@facebook.com", "1@s.whatsapp.net", null, 7]) {
      expect(isGroupId(jid)).toBe(false);
    }
  });

  it("links a Facebook group and shortens both kinds of id", () => {
    expect(facebookGroupUrl("2770785296278205@facebook")).toBe("https://www.facebook.com/groups/2770785296278205/");
    expect(facebookGroupUrl("120363175904566195@g.us")).toBeNull();
    expect(shortJid("2770785296278205@facebook")).toBe("2770785296278205");
    expect(shortJid("120363175904566195@g.us")).toBe("120363175904566195");
  });
});
