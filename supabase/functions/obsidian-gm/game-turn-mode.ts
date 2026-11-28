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
  // GAME_TURN input is serialized from resolvePlayerAction(): its campaign snapshot is named "campaign".\n  // Accept "world" as a compatibility alias for older/internal callers.\n  const snapshot = root.campaign ?? root.world;\n  if (root.mode === "OPENING" || !snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;\n  const world = snapshot as Record<string, unknown>;
  if (typeof world.calendarSystem !== "string" ||
      !/календарь экдрасиля 2\\.4/i.test(world.calendarSystem) ||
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
