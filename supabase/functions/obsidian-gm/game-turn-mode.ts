export function isOpeningGameTurnPayload(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    (value as Record<string, unknown>).mode === "OPENING";
}

/**
 * The application owns the Ekdrasil 2.4 clock. A model-generated timestamp
 * must never invalidate an otherwise valid action or a persisted dice pause.
 * The exact current date comes from the authenticated campaign snapshot.
 */
export function appOwnedEkdrasilDate(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const root = value as Record<string, unknown>;
  // GAME_TURN input is serialized from resolvePlayerAction(): its campaign snapshot is named "campaign".
  // Accept "world" as a compatibility alias for older/internal callers.
  const snapshot = root.campaign ?? root.world;
  if (root.mode === "OPENING" || !snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  const world = snapshot as Record<string, unknown>;
  if (typeof world.calendarSystem !== "string" ||
      !/календарь экдрасиля 2\.4/i.test(world.calendarSystem) ||
      typeof world.currentInGameDate !== "string" ||
      !world.currentInGameDate.trim()) return null;
  return world.currentInGameDate;
}

export function pinActionTurnToAppDate<T extends Record<string, unknown>>(
  turn: T,
  currentDate: string | null,
): T {
  return currentDate === null ? turn : { ...turn, newInGameDate: currentDate };
}


/**
 * A pending action may be resumed with an appended, server-verified roll
 * transcript. It is still the same action; a different player intent must
 * remain blocked until the pending action is resolved.
 */
export function isPendingActionContinuation(
  storedAction: string,
  submittedAction: string,
  completedRollCount: number,
): boolean {
  if (submittedAction === storedAction) return true;
  if (completedRollCount < 1 || !submittedAction.startsWith(storedAction)) return false;
  const continuation = submittedAction.slice(storedAction.length);
  return continuation.startsWith("\n\nПЕРВОНАЧАЛЬНОЕ РЕШЕНИЕ МАСТЕРА О ПРОВЕРКЕ");
}

/** A distinct non-empty player action explicitly replaces the unresolved intent. */
export function isPendingActionReplacement(
  storedAction: string,
  submittedAction: string,
  completedRollCount: number,
): boolean {
  return submittedAction.trim().length > 0 &&
    !isPendingActionContinuation(storedAction, submittedAction, completedRollCount);
}

/** Rebuild the trusted continuation transcript from a server-persisted roll after a client reload. */
export function buildPendingRollContinuation(
  storedAction: string,
  turn: Record<string, unknown>,
  completedRoll: Record<string, unknown>,
): string | null {
  const pendingRolls = Array.isArray(turn.rolls) ? turn.rolls.filter(
    (item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item),
  ) : [];
  const pending = pendingRolls.find((item) =>
    item.result === "ОЖИДАЕТСЯ БРОСОК ИГРОКА" && item.roller === "PLAYER",
  );
  if (!pending || pending.label !== completedRoll.label || pending.formula !== completedRoll.formula ||
      pending.dc !== completedRoll.dc || pending.targetType !== completedRoll.targetType ||
      completedRoll.roller !== "PLAYER" || !Array.isArray(completedRoll.dice) ||
      !Number.isInteger(completedRoll.modifier) || !Number.isInteger(completedRoll.total) ||
      typeof completedRoll.success !== "boolean" && completedRoll.success !== null) return null;
  const dice = completedRoll.dice.filter(
    (item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item),
  );
  if (dice.length !== completedRoll.dice.length || !dice.every((die) =>
    Number.isInteger(die.value) && Number.isInteger(die.sides) && typeof die.kept === "boolean"
  )) return null;
  const checkContext = {
    label: pending.label,
    formula: pending.formula,
    dc: pending.dc,
    targetType: pending.targetType,
    success: completedRoll.success,
    mechanics: turn.mechanics,
    consequences: turn.consequences,
    spatialAccounting: turn.spatialAccounting,
    nextAction: turn.nextAction,
  };
  const diceText = dice.map((die) => `d${die.sides}:${die.value}${die.kept ? "" : " (не учитывается)"}`).join(", ");
  const modifier = completedRoll.modifier as number;
  const total = completedRoll.total as number;
  const formula = String(completedRoll.formula);
  const label = String(completedRoll.label);
  const targetType = String(completedRoll.targetType);
  const dc = typeof completedRoll.dc === "number" ? completedRoll.dc : "UNKNOWN";
  const successText = completedRoll.success === null ? "сложность не задана" : completedRoll.success ? "УСПЕХ" : "ПРОВАЛ";
  const rollerText = "ФАКТИЧЕСКИЙ БРОСОК ИГРОКА ЗА ГЛАВНОГО ГЕРОЯ";
  return `${storedAction}\n\nПЕРВОНАЧАЛЬНОЕ РЕШЕНИЕ МАСТЕРА О ПРОВЕРКЕ (НЕ ПЕРЕСМАТРИВАТЬ И НЕ МЕНЯТЬ DC): ${JSON.stringify(checkContext)}\n${rollerText}: ${label}; формула ${formula}; результаты костей [${diceText}]; модификатор ${modifier >= 0 ? "+" : ""}${modifier}; итог ${total}. Это единственный результат броска. Примени именно первоначальное решение и правила D&D 2024; не меняй DC, не пересчитывай бонус, не проси повторить бросок и продолжи исходное действие.\n\nЗАФИКСИРОВАННЫЙ РЕЗУЛЬТАТ ПРОВЕРКИ: ${targetType === "AC" ? "AC " : targetType === "DC" ? "DC " : "цель "}${dc}; ${successText}. Не меняй DC и не пересчитывай бонус.`;
}
