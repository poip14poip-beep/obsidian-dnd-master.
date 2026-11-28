import { describe, expect, it } from "vitest";
import {
  appOwnedEkdrasilDate,
  isOpeningGameTurnPayload,
  pinActionTurnToAppDate,
} from "./game-turn-mode";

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

describe("server-owned Ekdrasil action date", () => {
  const currentDate = "13 Лот, 2000 год · 11:02 · Календарь Экдрасиля 2.4";

  it("reads only the current date from an ACTION campaign snapshot", () => {
    expect(appOwnedEkdrasilDate({
      mode: "ACTION",
      world: { calendarSystem: "Календарь Экдрасиля 2.4", currentInGameDate: currentDate },
    })).toBe(currentDate);
  });

  it("reads the production resolvePlayerAction payload from campaign, not only world", () => {
    expect(appOwnedEkdrasilDate({
      mode: "ACTION",
      action: "Обнажаю катану",
      campaign: { calendarSystem: "Календарь Экдрасиля 2.4", currentInGameDate: currentDate },
    })).toBe(currentDate);
  });

  it("does not pin dates for OPENING, other calendars, or malformed snapshots", () => {
    expect(appOwnedEkdrasilDate({
      mode: "OPENING",
      world: { calendarSystem: "Календарь Экдрасиля 2.4", currentInGameDate: currentDate },
    })).toBeNull();
    expect(appOwnedEkdrasilDate({
      mode: "ACTION",
      world: { calendarSystem: "Технический календарь 1.0", currentInGameDate: currentDate },
    })).toBeNull();
    expect(appOwnedEkdrasilDate(null)).toBeNull();
  });

  it("repairs a model-generated date drift without changing the rest of the pending turn", () => {
    const pending = { summary: "Кража", newInGameDate: "Межгодовой день 1, 2000 год · 00:15" };
    expect(pinActionTurnToAppDate(pending, currentDate)).toEqual({
      summary: "Кража",
      newInGameDate: currentDate,
    });
  });

  it("leaves turns unchanged when no canonical app date is available", () => {
    const pending = { summary: "Кража", newInGameDate: "UNKNOWN" };
    expect(pinActionTurnToAppDate(pending, null)).toBe(pending);
  });
});
