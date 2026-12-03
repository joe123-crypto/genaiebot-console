import { describe, expect, it } from "vitest";
import { parseCampaignDraft } from "@/src/lib/campaign-draft";
import { validCampaign } from "./fixtures/new-campaign";

describe("campaign creation draft migration", () => {
  it("removes old scheduling fields and renews the receipt ID while keeping content and group pauses", () => {
    const { captions: _captions, ...draft } = validCampaign();
    const old = { ...draft, schedule: { time: "09:15", timezone: "Africa/Harare", weekdays: [0] }, groups: [{ jid: "1@g.us", paused: true, weekdays: [0] }] };
    const parsed = parseCampaignDraft(JSON.stringify({ version: 1, draft: old, groupNames: { "1@g.us": "Market" } }));
    expect(parsed.draft).not.toHaveProperty("schedule");
    expect(parsed.draft.requestId).not.toBe(old.requestId);
    expect(parsed.draft.groups).toEqual([{ jid: "1@g.us", paused: true }]);
    expect(parsed.draft.images).toEqual(draft.images);
    expect(parsed.groupNames).toEqual({ "1@g.us": "Market" });
  });
  it("preserves the request ID on current drafts", () => {
    const { captions: _captions, ...draft } = validCampaign();
    expect(parseCampaignDraft(JSON.stringify({ version: 1, draft })).draft).toEqual(draft);
  });
});
