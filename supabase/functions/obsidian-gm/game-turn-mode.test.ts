import { describe, expect, it } from "vitest";
import { gameTurnAttemptTimeoutMs } from "./model-routing";
import {
  appOwnedEkdrasilDate,
  buildPendingRollContinuation,
  isOpeningGameTurnPayload,
  isPendingActionContinuation,
  isPendingActionReplacement,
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

describe("pending action continuation", () => {
  const action = "Обнажаю катану , пронзаю его";
  const marker = "\n\nПЕРВОНАЧАЛЬНОЕ РЕШЕНИЕ МАСТЕРА О ПРОВЕРКЕ";

  it("accepts the original action unchanged", () => {
    expect(isPendingActionContinuation(action, action, 0)).toBe(true);
  });

  it("accepts the same action with a verified roll transcript", () => {
    expect(isPendingActionContinuation(action, action + marker + ": DC AC 10; УСПЕХ", 1)).toBe(true);
  });

  it("rejects a different action even if a completed roll is supplied", () => {
    expect(isPendingActionContinuation(action, "Крадаю кошелёк" + marker + ": результат", 1)).toBe(false);
  });

  it("rejects an appended transcript when no completed roll is supplied", () => {
    expect(isPendingActionContinuation(action, action + marker + ": результат", 0)).toBe(false);
  });

  it("rejects arbitrary suffixes that are not the trusted continuation marker", () => {
    expect(isPendingActionContinuation(action, action + "\n\nИгрок передумал", 1)).toBe(false);
  });

  it("recognizes a different non-empty action as an explicit replacement", () => {
    expect(isPendingActionReplacement(action, "Убираю катану и достаю лук", 1)).toBe(true);
  });

  it("does not treat the original action or its verified continuation as a replacement", () => {
    expect(isPendingActionReplacement(action, action, 0)).toBe(false);
    expect(isPendingActionReplacement(action, action + marker + ": DC AC 10; УСПЕХ", 1)).toBe(false);
    expect(isPendingActionReplacement(action, "   ", 0)).toBe(false);
  });

  it("rebuilds a trusted continuation from the persisted successful attack roll", () => {
    const pendingTurn = {
      rolls: [{ label: "Атака катаной", formula: "1d20+11", dc: 10, targetType: "AC", roller: "PLAYER", result: "ОЖИДАЕТСЯ БРОСОК ИГРОКА" }],
      mechanics: "Атака против КД 10",
      consequences: "При попадании запросить урон",
      spatialAccounting: "Цель в пределах досягаемости",
      nextAction: "После попадания запросить бросок урона",
    };
    const roll = {
      label: "Атака катаной", formula: "1d20+11", dc: 10, targetType: "AC", roller: "PLAYER",
      dice: [{ value: 12, sides: 20, kept: true }], modifier: 11, total: 23, success: true,
    };
    const continuation = buildPendingRollContinuation(action, pendingTurn, roll);
    expect(continuation).toContain(action + "\n\nПЕРВОНАЧАЛЬНОЕ РЕШЕНИЕ МАСТЕРА");
    expect(continuation).toContain("итог 23");
    expect(continuation).toContain("УСПЕХ");
  });

  it("does not rebuild a continuation from a roll for a different check", () => {
    const pendingTurn = {
      rolls: [{ label: "Атака катаной", formula: "1d20+11", dc: 10, targetType: "AC", roller: "PLAYER", result: "ОЖИДАЕТСЯ БРОСОК ИГРОКА" }],
    };
    const roll = {
      label: "Ловкость рук", formula: "1d20+5", dc: 15, targetType: "DC", roller: "PLAYER",
      dice: [{ value: 12, sides: 20, kept: true }], modifier: 5, total: 17, success: true,
    };
    expect(buildPendingRollContinuation(action, pendingTurn, roll)).toBeNull();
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


describe("mobile game-master request budget", () => {
  it("keeps both provider attempts within the client request deadline", () => {
    const totalProviderBudget = gameTurnAttemptTimeoutMs(0) + gameTurnAttemptTimeoutMs(1);
    expect(gameTurnAttemptTimeoutMs(0)).toBe(26_000);
    expect(gameTurnAttemptTimeoutMs(1)).toBe(16_000);
    expect(totalProviderBudget).toBeLessThan(60_000);
  });
});
