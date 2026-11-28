export function isOpeningGameTurnPayload(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    (value as Record<string, unknown>).mode === "OPENING";
}
