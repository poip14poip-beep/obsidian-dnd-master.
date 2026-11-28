import { describe, expect, it } from "vitest";
import { isOpeningGameTurnPayload } from "./game-turn-mode";

describe("isOpeningGameTurnPayload", () => {
  it("recognizes the service-only campaign opening mode", () => {
    expect(isOpeningGameTurnPayload({ mode: "OPENING", action: "" })).toBe(true);
  });

  it("does not classify normal player actions as campaign opening", () => {
    expect(isOpeningGameTurnPayload({ mode: "ACTION", action: "Открываю дверь" })).toBe(false);
    expect(isOpeningGameTurnPayload({ action: "Открываю дверь" })).toBe(false);
    expect(isOpeningGameTurnPayload(null)).toBe(false);
    expect(isOpeningGameTurnPayload([])).toBe(false);
  });
});
