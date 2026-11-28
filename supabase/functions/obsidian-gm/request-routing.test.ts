import { describe, expect, it } from "bun:test";
import { isCampaignOpeningRequest } from "./request-routing.ts";

describe("isCampaignOpeningRequest", () => {
  it("recognizes the explicit OPENING lifecycle request", () => {
    expect(isCampaignOpeningRequest({ mode: "OPENING", action: "служебное открытие" })).toBe(true);
  });

  it("does not bypass the pending-action lock for ordinary player actions", () => {
    expect(isCampaignOpeningRequest({ mode: "ACTION", action: "достаю лук" })).toBe(false);
    expect(isCampaignOpeningRequest({ action: "достаю лук" })).toBe(false);
  });

  it("does not treat malformed input as a campaign opening", () => {
    expect(isCampaignOpeningRequest(null)).toBe(false);
    expect(isCampaignOpeningRequest([])).toBe(false);
    expect(isCampaignOpeningRequest("OPENING")).toBe(false);
  });
});
